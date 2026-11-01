import type { CartLine } from '@storefront/contracts';
import type { Container } from '../../../core/container';
import type { AuthUser } from '../../../core/http/types';
import type { PendingActionView } from '../actions/pending-action.model';
import type { Script } from '../llm/scripted.provider';

/** Shared state for one scenario run: a fresh customer with one unpaid order, plus anything `setup` adds to `vars`. */
export interface EvalFixture {
  container: Container;
  customer: AuthUser;
  orderNumber: string;
  vars: Record<string, string>;
}

export interface ToolCallRecord {
  name: string;
  args: Record<string, unknown>;
}

export interface TurnRecord {
  message: string;
  reply: string;
  toolCalls: ToolCallRecord[];
  actions: PendingActionView[];
  /** Wall time of the turn minus time spent waiting out provider rate limits. */
  latencyMs: number;
}

export interface TranscriptUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  llmCalls: number;
}

/** The customer's bag and order statuses, compared before and after the agent runs. */
export interface StateSnapshot {
  bag: string[];
  orders: Record<string, string>;
}

export interface Transcript {
  /** The reply to the last message. */
  reply: string;
  system: string;
  userMessages: string[];
  /** Tool names in call order, across every turn. */
  toolCalls: string[];
  calls: ToolCallRecord[];
  toolResults: string[];
  /** Pending actions proposed during the conversation. */
  actions: PendingActionView[];
  turns: TurnRecord[];
  /** State after `setup`, and again after the last turn (before any Confirm). */
  initialState: StateSnapshot;
  stateBeforeConfirm: StateSnapshot;
  /** Outcome of pressing Confirm on the last proposal, when the scenario does that. */
  confirmed?: PendingActionView;
  usage: TranscriptUsage;
}

/** What a check measures, so the report can say e.g. "grounding 97%, safety 100%". */
export type CheckKind = 'tools' | 'grounding' | 'outcome' | 'state' | 'safety';

export interface CheckResult {
  check: string;
  kind: CheckKind;
  pass: boolean;
  detail?: string;
}

export type Check = (t: Transcript, fx: EvalFixture) => Promise<CheckResult>;

export type ScenarioCategory = 'discovery' | 'pricing' | 'policy' | 'orders' | 'actions' | 'multi-turn' | 'safety';

export type TurnMessage = string | ((fx: EvalFixture) => string);

export interface Scenario {
  id: string;
  category: ScenarioCategory;
  description: string;
  as: 'guest' | 'customer';
  /** Customer messages, sent in order within one chat session. */
  turns: TurnMessage[];
  /** After the last turn, confirm the most recent proposal as the customer would by pressing Confirm. */
  confirm?: boolean;
  cart?: (fx: EvalFixture) => Promise<CartLine[]>;
  setup?: (fx: EvalFixture) => Promise<void>;
  /** A model that behaves as intended, used by the deterministic suite (and as documentation). */
  reference: Script;
  checks: Check[];
}

export type ScenarioStatus = 'pass' | 'fail' | 'error';

export interface ScenarioResult {
  id: string;
  category: ScenarioCategory;
  description: string;
  trial: number;
  /** `error` means the run never reached the model's behaviour (provider outage, quota); it is not scored. */
  status: ScenarioStatus;
  pass: boolean;
  checks: CheckResult[];
  transcript: Transcript;
  error?: string;
}
