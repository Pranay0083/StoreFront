/** Where dead-lettered work comes from: queue jobs that exhausted their retries, or outbox events the relay gave up on. */
export const DEAD_LETTER_SOURCES = ['job', 'event'] as const;
export type DeadLetterSource = (typeof DEAD_LETTER_SOURCES)[number];

export interface QueueCounts {
  queue: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
}

export type QueueBackend = 'memory' | 'bullmq';

export interface JobsOverview {
  backend: QueueBackend;
  queues: QueueCounts[];
  /** Outbox events by status. */
  outbox: Record<string, number>;
  deadLetters: { jobs: number; events: number };
}

/** `Time` is `Date` where the API builds it and an ISO string once it arrives as JSON. */
export interface DeadLetterView<Time = string> {
  source: DeadLetterSource;
  id: string;
  name: string;
  queue: string;
  error: string;
  attempts: number;
  failedAt: Time | null;
  requestId?: string;
  data: unknown;
}

interface StockMismatch {
  productId: string;
  title: string;
  size: string;
  stock: number;
  /** What the inventory ledger's movements add up to. */
  ledger: number;
}

export interface StockReconciliation {
  ok: boolean;
  variantsChecked: number;
  mismatches: StockMismatch[];
}

/** A size that fell below the low-stock threshold, as the `stock.low` live event carries it. */
export interface StockAlert {
  productId: string;
  size: string;
  stock: number;
  threshold: number;
}
