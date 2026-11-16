import type { CartItem } from './cart';
import type { OrderStatus } from './orders';

/** Changes the shopping assistant may propose; each needs the customer's Confirm before it runs. */
export const AGENT_ACTION_TYPES = ['add_to_cart', 'cancel_order', 'request_refund'] as const;
export type AgentActionType = (typeof AGENT_ACTION_TYPES)[number];

export const AGENT_ACTION_LABELS: Record<AgentActionType, string> = {
  add_to_cart: 'Add to bag',
  cancel_order: 'Cancel order',
  request_refund: 'Request refund',
};

export const AGENT_ACTION_STATUSES = ['pending', 'executing', 'completed', 'declined', 'failed', 'expired'] as const;
export type AgentActionStatus = (typeof AGENT_ACTION_STATUSES)[number];

export interface AgentOrderActionResult {
  orderNumber: string;
  status: OrderStatus;
}

export interface AgentActionResults {
  add_to_cart: { item: CartItem | null; cartCount: number };
  cancel_order: AgentOrderActionResult;
  request_refund: AgentOrderActionResult;
}

/** A proposed change as the model and the widget see it. */
export type PendingActionView = {
  [K in AgentActionType]: {
    id: string;
    type: K;
    summary: string;
    status: AgentActionStatus;
    expiresAt: string;
    result?: AgentActionResults[K];
    error?: string;
  };
}[AgentActionType];

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  llmCalls: number;
}

export interface AgentMessageUsage extends AgentUsage {
  provider: string;
  model: string;
  latencyMs: number;
}

export interface AgentChatResult {
  reply: string;
  sessionId: string;
  actions: PendingActionView[];
  usage: AgentMessageUsage;
}

/** Progress the agent reports while it works on one message. */
export type AgentEvent =
  | { type: 'token'; text: string }
  | { type: 'tool'; name: string; title: string; status: 'start' | 'end'; ok?: boolean }
  | { type: 'action'; action: PendingActionView };

/** Server-Sent Events of `POST /agent/chat/stream`: every AgentEvent, then `done` or `error`. */
export type AgentStreamEvent =
  | { [K in AgentEvent['type']]: { event: K; data: Extract<AgentEvent, { type: K }> } }[AgentEvent['type']]
  | { event: 'done'; data: AgentChatResult }
  | { event: 'error'; data: { error: string; status: number } };
