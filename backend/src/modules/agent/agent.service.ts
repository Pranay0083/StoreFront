import {
  sizesInStock,
  type AgentChatResult,
  type AgentEvent,
  type AgentMessageUsage,
  type AgentProductCard,
  type AgentUsage,
  type CartItem,
  type CartLine,
  type PendingActionView,
} from '@storefront/contracts';
import { config } from '../../core/config/env';
import { AppError, BadGatewayError, ServiceUnavailableError } from '../../core/errors';
import { CircuitOpenError } from '../../core/resilience/circuit-breaker';
import type { AuthUser } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as cart from '../cart/cart.service';
import * as catalog from '../catalog/catalog.service';
import { observeLlmCall } from '../operations/business-metrics';
import { buildSystemPrompt } from './agent.prompt';
import { buildContextWindow } from './context/context-window';
import * as conversations from './conversation.repository';
import { llmProvider } from './llm/llm-provider.factory';
import { LLMAbortedError, type LLMMessage, type LLMProvider, type LLMRequest, type LLMResponse, type LLMUsage } from './llm/llm.types';
import { costUsd } from './llm/model-pricing';
import { toolUsePolicy } from './safety/tool-policy';
import { guardOutput, wrapToolResult } from './safety/untrusted-content';
import { agentTools, type ToolContext } from './tools';
import { addUsage, noUsage } from './usage/usage';

/*
 * Runs the tool-calling loop for one customer message, streaming progress through `onEvent`.
 */

const log = moduleLogger('agent');

/** Cap on one model response, tool calls included. */
const MAX_REPLY_TOKENS = 2048;

interface ChatInput {
  sessionId: string;
  message: string;
  context?: { path?: string; cart?: CartLine[] };
}

interface ChatOptions {
  onEvent?: (event: AgentEvent) => void;
  signal?: AbortSignal;
  /** The model to use instead of the configured one, e.g. each model the eval suite grades. */
  provider?: LLMProvider;
}

const FALLBACK_REPLY = 'I looked into that but could not finish the request. Could you rephrase?';
const REFUSAL_REPLY = "I can't help with that one, but I'm happy to help you find something in the store.";

export async function chat(input: ChatInput, user: AuthUser | null, options: ChatOptions = {}): Promise<AgentChatResult> {
  const provider = options.provider ?? llmProvider();
  log.debug(
    {
      sessionId: input.sessionId,
      userId: user?.id ?? null,
      chars: input.message.length,
      streaming: !!options.onEvent,
      provider: provider?.name ?? null,
    },
    'Chat: got a customer message',
  );
  if (!provider) {
    log.warn('Chat: no AI provider is configured; set ANTHROPIC_API_KEY or GROQ_API_KEY in backend/.env');
    throw new ServiceUnavailableError(SHOPPER_MESSAGES.notConfigured);
  }
  try {
    return await run(provider, input, user, options);
  } catch (e) {
    if (e instanceof CircuitOpenError) {
      log.warn({ provider: provider.name }, 'Chat: the AI provider circuit is open after repeated outages; failing fast');
      throw new ServiceUnavailableError(SHOPPER_MESSAGES.busy);
    }
    if (e instanceof AppError || e instanceof LLMAbortedError) throw e;
    const status = (e as { status?: number }).status;
    // The technical reason goes to the log; shoppers get a message they can act on.
    if (status === 429) {
      log.warn({ status, provider: provider.name }, 'AI provider rate limit reached (consider a model or plan with higher limits)');
      throw new BadGatewayError(SHOPPER_MESSAGES.busy);
    }
    if (status === 401 || status === 403) {
      log.error({ status, provider: provider.name }, 'AI provider rejected the API key; check ANTHROPIC_API_KEY / GROQ_API_KEY');
      throw new BadGatewayError(SHOPPER_MESSAGES.unavailable);
    }
    log.error({ err: e, status, provider: provider.name }, 'AI provider request failed');
    throw new BadGatewayError(SHOPPER_MESSAGES.failed);
  }
}

/** What shoppers see when Aria cannot answer; the technical reason is logged instead. */
const SHOPPER_MESSAGES = {
  notConfigured: 'The shopping assistant is not configured on this store yet.',
  busy: 'Aria is busy right now. Please try again in a moment.',
  unavailable: 'Aria is unavailable right now. Please try again later.',
  failed: 'Aria couldn’t answer just now. Please try again.',
};

/** The same agent on another model, e.g. each model the eval suite grades. */
export function withProvider(provider: LLMProvider) {
  return {
    chat: (input: ChatInput, user: AuthUser | null, options: ChatOptions = {}) => chat(input, user, { ...options, provider }),
  };
}

export async function history(sessionId: string) {
  if (!sessionId) return [];
  log.debug({ sessionId }, 'History: loading the visible messages of the session');
  const convo = await conversations.findBySession(sessionId);
  return (convo?.messages ?? [])
    .filter(m => m.role === 'user' || m.role === 'assistant')
    .map(m => ({ role: m.role, content: m.content, at: m.at, ...(m.action ? { action: m.action } : {}) }));
}

async function run(provider: LLMProvider, input: ChatInput, user: AuthUser | null, options: ChatOptions): Promise<AgentChatResult> {
  const started = Date.now();
  const emit = options.onEvent ?? (() => {});
  const maxToolTurns = config().AGENT_MAX_TOOL_TURNS;
  const convo = await conversations.findOrStart(input.sessionId);
  if (user) {
    convo.userId = user.id;
    convo.userEmail = user.email;
    convo.userName = user.name;
  }
  convo.messages.push({ role: 'user', content: input.message, at: new Date() });

  const bag = await loadBag(user, input.context?.cart);
  const ctx: ToolContext = {
    user,
    channel: 'widget',
    sessionId: input.sessionId,
    cart: bag.map(i => ({ productId: i.productId, size: i.size, qty: i.qty })),
  };
  log.debug({ sessionId: input.sessionId, bagLines: bag.length }, 'Chat: loaded the bag, building the context window');
  const window = await buildContextWindow(convo, provider, await conversations.actionStatuses(convo.messages));
  let usage = noUsage();
  if (window.summarizationUsage) usage = addUsage(usage, priced(provider, provider.model, window.summarizationUsage, 0, 'ok'));

  const system = buildSystemPrompt(user, { path: input.context?.path, cart: bag, summary: window.summary, canAct: user !== null });
  const messages: LLMMessage[] = [...window.messages];
  const tools = agentTools.definitions(ctx);
  const policy = toolUsePolicy(input.message, { maxCalls: maxToolTurns + 2, maxProposals: 1 });
  const proposed: PendingActionView[] = [];
  let reply = '';

  try {
    for (let turn = 0; turn < maxToolTurns; turn++) {
      log.debug({ sessionId: input.sessionId, turn, messages: messages.length, tools: tools.length }, 'Chat: asking the model');
      const { res, usage: callUsage } = await generate(
        provider,
        { system, messages, tools, maxTokens: MAX_REPLY_TOKENS },
        emit,
        options.signal,
      );
      usage = addUsage(usage, callUsage);
      if (res.stopReason === 'refusal') {
        log.debug({ sessionId: input.sessionId, turn }, 'Chat: the model refused; answering with the refusal reply');
        reply = REFUSAL_REPLY;
        break;
      }
      if (!res.toolCalls.length) {
        log.debug({ sessionId: input.sessionId, turn }, 'Chat: the model answered without calling a tool');
        reply = res.content.trim();
        break;
      }
      log.debug({ sessionId: input.sessionId, turn, toolCalls: res.toolCalls.map(c => c.name) }, 'Chat: the model called tools');
      messages.push({ role: 'assistant', content: res.content, toolCalls: res.toolCalls, native: res.native });
      for (const call of res.toolCalls) {
        const tool = agentTools.get(call.name);
        const title = tool?.title ?? call.name;
        emit({ type: 'tool', name: call.name, title, status: 'start' });
        const decision = policy.check(call.name, tool);
        const exec = decision.allowed
          ? await agentTools.execute(call.name, call.arguments, ctx)
          : { ok: false, result: { error: decision.reason }, action: undefined };
        emit({ type: 'tool', name: call.name, title, status: 'end', ok: exec.ok });
        if (exec.action) {
          proposed.push(exec.action);
          emit({ type: 'action', action: exec.action });
        }
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: wrapToolResult(call.name, exec.result),
          isError: !exec.ok,
        });
        convo.messages.push({
          role: 'tool',
          toolName: call.name,
          content: JSON.stringify({ args: call.arguments, result: exec.result }).slice(0, 3000),
          at: new Date(),
        });
      }
    }
  } catch (err) {
    if (options.signal?.aborted) {
      log.debug({ sessionId: input.sessionId }, 'Chat: the client went away; saving what we have');
      await convo.save();
      throw new LLMAbortedError();
    }
    throw err;
  }

  const guarded = guardOutput(reply || FALLBACK_REPLY, system);
  if (guarded.leaked) log.warn({ sessionId: input.sessionId }, 'Chat: the reply quoted the system prompt; replaced it');
  reply = guarded.reply;
  const action = proposed.at(-1);
  const messageUsage: AgentMessageUsage = { provider: provider.name, model: provider.model, ...usage, latencyMs: Date.now() - started };
  convo.messages.push({
    role: 'assistant',
    content: reply,
    usage: messageUsage,
    ...(action ? { action: { id: action.id, type: action.type, summary: action.summary } } : {}),
    at: new Date(),
  });
  convo.usage = addUsage(convo.usage ?? noUsage(), usage);
  log.debug({ sessionId: input.sessionId, messages: convo.messages.length }, 'DB conversations.save: storing the turn');
  await convo.save();
  log.info(
    { sessionId: input.sessionId, userId: user?.id, llmCalls: usage.llmCalls, costUsd: usage.costUsd },
    'Agent processed chat message',
  );
  const products = await linkedProducts(reply);
  if (products.length) emit({ type: 'products', products });
  return { reply, sessionId: input.sessionId, actions: proposed, products, usage: messageUsage };
}

async function generate(
  provider: LLMProvider,
  request: LLMRequest,
  emit: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<{ res: LLMResponse; usage: AgentUsage }> {
  const started = Date.now();
  try {
    const res = await provider.generate(request, { onText: text => emit({ type: 'token', text }), signal });
    const outcome = res.stopReason === 'refusal' ? 'refusal' : 'ok';
    return { res, usage: priced(provider, res.model || provider.model, res.usage, Date.now() - started, outcome) };
  } catch (err) {
    observeLlmCall({
      provider: provider.name,
      model: provider.model,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      latencyMs: Date.now() - started,
      outcome: 'error',
    });
    throw err;
  }
}

/** Prices one model call and reports it to metrics. */
function priced(provider: LLMProvider, model: string, u: LLMUsage, latencyMs: number, outcome: 'ok' | 'refusal'): AgentUsage {
  const cost = costUsd(model, u);
  observeLlmCall({ provider: provider.name, model, ...u, costUsd: cost, latencyMs, outcome });
  return { ...u, costUsd: cost, llmCalls: 1 };
}

async function loadBag(user: AuthUser | null, lines: CartLine[] = []): Promise<CartItem[]> {
  try {
    return user ? await cart.getItems(user.id) : await cart.hydrate(lines);
  } catch (err) {
    log.warn({ err }, 'Could not load the bag for the agent');
    return [];
  }
}

/** `[Title](/products/slug)` links in a reply: the products Aria recommended, in the order she mentions them. */
const PRODUCT_LINK = /\]\(\/products\/([a-z0-9-]+)\)/g;
const MAX_PRODUCT_CARDS = 6;

/** Cards for the products the reply links to, read fresh from the catalog (so price and stock are current). */
async function linkedProducts(reply: string): Promise<AgentProductCard[]> {
  const slugs = [...new Set([...reply.matchAll(PRODUCT_LINK)].map(m => m[1]))].slice(0, MAX_PRODUCT_CARDS);
  if (!slugs.length) return [];
  log.debug({ slugs }, 'Chat: loading the products the reply links to, for the cards');
  const found = await Promise.all(slugs.map(slug => catalog.findBySlug(slug)));
  const cards = found
    .filter(p => p !== null)
    .map(p => ({
      slug: p.slug,
      title: p.title,
      ...(p.images[0] && { image: p.images[0] }),
      price: p.price,
      ...(p.compareAtPrice && p.compareAtPrice > p.price && { compareAtPrice: p.compareAtPrice }),
      rating: p.rating ?? 0,
      numReviews: p.numReviews ?? 0,
      sizesInStock: sizesInStock(p),
    }));
  log.debug({ linked: slugs.length, cards: cards.length }, 'Chat: product cards ready');
  return cards;
}
