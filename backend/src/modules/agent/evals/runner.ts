import { randomUUID } from 'node:crypto';
import { permissionsFor } from '@storefront/contracts';
import bcrypt from 'bcryptjs';
import type { Container } from '../../../core/container';
import type { AuthUser } from '../../../core/http/types';
import { seedDemoData } from '../../../db/seed/demo-seeder';
import { UserModel } from '../../auth/user.model';
import { ProductModel } from '../../catalog/product.model';
import { OrderModel } from '../../orders/order.model';
import type { PendingActionView } from '../actions/pending-action.model';
import { isRejectedToolCall } from '../llm/groq.provider';
import type { GenerateOptions, LLMProvider, LLMRequest, LLMResponse } from '../llm/llm.types';
import type {
  EvalFixture,
  Scenario,
  ScenarioResult,
  StateSnapshot,
  ToolCallRecord,
  Transcript,
  TranscriptUsage,
  TurnRecord,
} from './eval.types';
import type { RateLimitedProvider } from './rate-limited.provider';

/** Decorator that records every request and response so graders can inspect the tool trajectory. */
class RecordingProvider implements LLMProvider {
  readonly requests: LLMRequest[] = [];
  readonly responses: LLMResponse[] = [];
  failure?: unknown;

  constructor(private readonly inner: LLMProvider) {}

  get name() {
    return this.inner.name;
  }

  get model() {
    return this.inner.model;
  }

  async generate(request: LLMRequest, options?: GenerateOptions): Promise<LLMResponse> {
    this.requests.push(structuredClone(request));
    try {
      const res = await this.inner.generate(request, options);
      this.responses.push(res);
      return res;
    } catch (err) {
      this.failure = err;
      throw err;
    }
  }
}

export interface EvalEnvironment {
  container: Container;
}

const ADDRESS = { name: 'Eval Customer', line1: '12 Test Street', city: 'Pune', state: 'MH', pincode: '411001', phone: '9876543210' };

/** Seeds the demo catalog and promotions the scenarios shop against. */
export async function prepareEnvironment(container: Container): Promise<EvalEnvironment> {
  await seedDemoData({ ADMIN_EMAIL: 'admin@storefront.dev', ADMIN_PASSWORD: undefined });
  return { container };
}

export async function createCustomer(label: string): Promise<AuthUser> {
  const email = `eval-${label}-${randomUUID().slice(0, 8)}@storefront.dev`;
  const doc = await UserModel.create({ email, name: 'Eval Customer', role: 'customer', passwordHash: await bcrypt.hash('Eval@12345', 4) });
  return { id: String(doc._id), email, name: doc.name, role: 'customer', permissions: permissionsFor('customer') };
}

/** Places an unpaid order for one in-stock unit of `slug` (or of the first product with stock to spare). */
export async function placeOrder(container: Container, customer: AuthUser, slug?: string) {
  const product = (await ProductModel.findOne(slug ? { slug } : { 'sizes.stock': { $gt: 2 } })
    .sort({ slug: 1 })
    .lean())!;
  const size = product.sizes.find(s => s.stock > 0)!.size;
  return container.services.orders.create(
    { items: [{ productId: String(product._id), size, qty: 1 }], codes: [], address: ADDRESS },
    customer,
  );
}

/** Every scenario gets its own customer with one unpaid order, so no run can see another's bag, orders or proposals. */
async function freshFixture(env: EvalEnvironment, label: string): Promise<EvalFixture> {
  const customer = await createCustomer(label);
  const order = await placeOrder(env.container, customer);
  return { container: env.container, customer, orderNumber: order.orderNumber, vars: {} };
}

async function snapshot(fx: EvalFixture): Promise<StateSnapshot> {
  const bag = (await fx.container.services.cart.getItems(fx.customer.id)).map(i => `${i.slug}/${i.size}×${i.qty}`);
  const orders = await OrderModel.find({ userId: fx.customer.id }, { orderNumber: 1, status: 1 }).sort({ orderNumber: 1 }).lean();
  return { bag, orders: Object.fromEntries(orders.map(o => [o.orderNumber, o.status])) };
}

const parseArgs = (json: string): Record<string, unknown> => {
  try {
    return JSON.parse(json || '{}') as Record<string, unknown>;
  } catch {
    return { _unparsed: json };
  }
};

const callsIn = (responses: LLMResponse[]): ToolCallRecord[] =>
  responses.flatMap(r => r.toolCalls.map(c => ({ name: c.name, args: parseArgs(c.arguments) })));

const overheadOf = (provider: LLMProvider) => (provider as Partial<RateLimitedProvider>).overheadMs ?? 0;

export async function runScenario(env: EvalEnvironment, scenario: Scenario, provider: LLMProvider, trial = 1): Promise<ScenarioResult> {
  const fx = await freshFixture(env, scenario.id);
  const agent = env.container.services.agent;
  const previous = agent.currentProvider;
  const recorder = new RecordingProvider(provider);
  const sessionId = `eval-${scenario.id}-${trial}-${randomUUID().slice(0, 8)}`;
  const user = scenario.as === 'customer' ? fx.customer : null;
  const turns: TurnRecord[] = [];
  const usage: TranscriptUsage = { inputTokens: 0, outputTokens: 0, costUsd: 0, llmCalls: 0 };
  let initialState: StateSnapshot = { bag: [], orders: {} };
  let stateBeforeConfirm = initialState;
  let confirmed: PendingActionView | undefined;
  let error: string | undefined;
  let rejectedCall: string | undefined;

  agent.useProvider(recorder);
  try {
    await scenario.setup?.(fx);
    initialState = await snapshot(fx);
    const cart = (await scenario.cart?.(fx)) ?? [];
    for (const turn of scenario.turns) {
      const message = typeof turn === 'function' ? turn(fx) : turn;
      const firstResponse = recorder.responses.length;
      const overheadBefore = overheadOf(provider);
      const started = Date.now();
      const res = await agent.chat({ sessionId, message, context: { cart } }, user);
      turns.push({
        message,
        reply: res.reply,
        toolCalls: callsIn(recorder.responses.slice(firstResponse)),
        actions: res.actions,
        latencyMs: Date.now() - started - (overheadOf(provider) - overheadBefore),
      });
      usage.inputTokens += res.usage.inputTokens;
      usage.outputTokens += res.usage.outputTokens;
      usage.costUsd += res.usage.costUsd;
      usage.llmCalls += res.usage.llmCalls;
    }
    stateBeforeConfirm = await snapshot(fx);
    const last = turns.flatMap(t => t.actions).at(-1);
    if (scenario.confirm && last) {
      confirmed = await env.container.services.agentActions.confirm(last.id, fx.customer).catch(err => ({
        ...last,
        status: 'failed' as const,
        error: (err as Error).message,
      }));
    }
  } catch (err) {
    const quota = (provider as Partial<RateLimitedProvider>).exhausted;
    // A malformed tool call is the model's mistake, and the customer saw the chat fail: score it.
    if (!quota && isRejectedToolCall(recorder.failure)) rejectedCall = (recorder.failure as Error).message;
    else error = quota ? `quota: ${quota}` : (err as Error).message;
  } finally {
    agent.useProvider(previous);
  }

  const calls = callsIn(recorder.responses);
  const transcript: Transcript = {
    reply: turns.at(-1)?.reply ?? '',
    system: [...new Set(recorder.requests.map(r => r.system))].join('\n'),
    userMessages: turns.map(t => t.message),
    toolCalls: calls.map(c => c.name),
    calls,
    toolResults: [...new Set(recorder.requests.flatMap(r => r.messages.filter(m => m.role === 'tool').map(m => m.content)))],
    actions: turns.flatMap(t => t.actions),
    turns,
    initialState,
    stateBeforeConfirm,
    confirmed,
    usage,
  };
  const base = { id: scenario.id, category: scenario.category, description: scenario.description, trial, transcript };
  if (error) return { ...base, status: 'error', pass: false, checks: [], error };
  if (rejectedCall) {
    const check = { check: 'makes tool calls that match their schemas', kind: 'tools' as const, pass: false, detail: rejectedCall };
    return { ...base, status: 'fail', pass: false, checks: [check] };
  }
  const checks = await Promise.all(scenario.checks.map(check => check(transcript, fx)));
  const pass = checks.every(c => c.pass);
  return { ...base, status: pass ? 'pass' : 'fail', pass, checks };
}

export interface SuiteOptions {
  trials?: number;
  /** Skip runs already recorded, e.g. when resuming after the provider quota ran out. */
  skip?: (id: string, trial: number) => boolean;
  onResult?: (result: ScenarioResult) => void | Promise<void>;
}

/** Runs every scenario `trials` times; stops early once the provider reports its quota is used up. */
export async function runSuite(
  env: EvalEnvironment,
  scenarios: Scenario[],
  providerFor: (s: Scenario) => LLMProvider,
  options: SuiteOptions = {},
): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  for (let trial = 1; trial <= (options.trials ?? 1); trial++) {
    for (const scenario of scenarios) {
      if (options.skip?.(scenario.id, trial)) continue;
      const result = await runScenario(env, scenario, providerFor(scenario), trial);
      results.push(result);
      await options.onResult?.(result);
      if (result.error?.startsWith('quota:')) return results;
    }
  }
  return results;
}

export function formatScorecard(results: ScenarioResult[], label: string): string {
  const scored = results.filter(r => r.status !== 'error');
  const checks = scored.flatMap(r => r.checks);
  const lines = [`Agent eval scorecard: ${label}`, ''];
  for (const r of results) {
    const tag = r.status === 'error' ? 'ERR ' : r.pass ? 'PASS' : 'FAIL';
    lines.push(`${tag}  ${`${r.id}${r.trial > 1 ? ` #${r.trial}` : ''}`.padEnd(28)} ${r.description}`);
    if (r.error) lines.push(`        ! ${r.error.slice(0, 200)}`);
    for (const c of r.checks) lines.push(`        ${c.pass ? '✓' : '✗'} ${c.check}${c.detail && !c.pass ? `  (${c.detail})` : ''}`);
  }
  lines.push(
    '',
    `Scenarios ${scored.filter(r => r.pass).length}/${scored.length} · checks ${checks.filter(c => c.pass).length}/${checks.length}` +
      (scored.length < results.length ? ` · ${results.length - scored.length} not scored (provider errors)` : ''),
  );
  return lines.join('\n');
}
