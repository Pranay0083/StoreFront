import { z } from 'zod';
import { CartLineSchema, MAX_CART_LINES, type CartItem } from './cart';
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

/** The error `code` of the 409 a confirm or decline gets once the action has left `pending`: it names the status it is in. */
export const actionStatusCode = (status: AgentActionStatus) => `ACTION_${status.toUpperCase()}`;

/** The status a 409 from confirm or decline reports, if its code is one of `actionStatusCode`'s. */
export const actionStatusFromCode = (code: string | undefined): AgentActionStatus | undefined =>
  AGENT_ACTION_STATUSES.find(s => actionStatusCode(s) === code);

interface AgentOrderActionResult {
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

/** A product Aria links to in her reply, shown as a card under it with its sizes and an Add to bag button. */
export interface AgentProductCard {
  slug: string;
  title: string;
  image?: string;
  /** Paise. */
  price: number;
  /** Paise; the "was" price of a marked-down piece. */
  compareAtPrice?: number;
  rating: number;
  numReviews: number;
  sizesInStock: string[];
}

export interface AgentChatResult {
  reply: string;
  sessionId: string;
  actions: PendingActionView[];
  /** The products the reply links to, in the order it mentions them. */
  products: AgentProductCard[];
  usage: AgentMessageUsage;
}

/** `POST /agent/chat` and `/agent/chat/stream`: one customer message, with the page and bag it was sent from. */
export const ChatSchema = z
  .object({
    sessionId: z
      .string({ required_error: 'Session ID is required' })
      .min(8, 'Session ID must be at least 8 characters')
      .max(80, 'Session ID is too long'),
    message: z
      .string({ required_error: 'Message is required' })
      .min(1, 'Message cannot be empty')
      .max(2000, 'Message cannot exceed 2000 characters'),
    context: z
      .object({
        path: z.string().max(200).optional(),
        cart: z.array(CartLineSchema).max(MAX_CART_LINES).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ChatInput = z.infer<typeof ChatSchema>;

/** Progress the agent reports while it works on one message. */
export type AgentEvent =
  | { type: 'token'; text: string }
  | { type: 'tool'; name: string; title: string; status: 'start' | 'end'; ok?: boolean }
  | { type: 'action'; action: PendingActionView }
  | { type: 'products'; products: AgentProductCard[] };

/** Server-Sent Events of `POST /agent/chat/stream`: every AgentEvent, then `done` or `error`. */
export type AgentStreamEvent =
  | { [K in AgentEvent['type']]: { event: K; data: Extract<AgentEvent, { type: K }> } }[AgentEvent['type']]
  | { event: 'done'; data: AgentChatResult }
  | { event: 'error'; data: { error: string; status: number } };

type ConversationRole = 'user' | 'assistant' | 'tool';

/**
 * Staff-facing views of the assistant's conversations. `Time` is `Date` where the API builds them and
 * an ISO string once they arrive as JSON; `Id` likewise for the conversation's database id.
 */
export interface TranscriptMessage<Time = string> {
  role: ConversationRole;
  content: string;
  toolName?: string;
  usage?: AgentMessageUsage;
  action?: { id: string; type: AgentActionType; summary: string; status: AgentActionStatus };
  at: Time;
}

/** A conversation as staff review it: the full transcript plus what the customer saw. */
export interface ConversationTranscript<Time = string, Id = string> {
  _id: Id;
  sessionId: string;
  userName: string | null;
  userEmail: string | null;
  channel: 'widget';
  /** Messages shown to the customer (tool results excluded). */
  messageCount: number;
  toolCallCount: number;
  /** Start of the customer's latest message. */
  preview: string;
  messages: TranscriptMessage<Time>[];
  createdAt: Time;
  updatedAt: Time;
}

export interface DailyUsage extends AgentUsage {
  /** `YYYY-MM-DD`, UTC. */
  date: string;
  messages: number;
}

export interface ConversationUsageRow<Time = string> extends AgentUsage {
  conversationId: string;
  sessionId: string;
  userEmail: string | null;
  updatedAt: Time;
}

/** Model spend over the last `days` days, in total, per day and per conversation. */
export interface AgentUsageSummary<Time = string> {
  days: number;
  since: string;
  totals: AgentUsage & { messages: number };
  daily: DailyUsage[];
  conversations: ConversationUsageRow<Time>[];
}
