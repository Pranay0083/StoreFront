import type { QueueBackend, QueueCounts } from '@storefront/contracts';

export interface JobContext {
  jobId: string;
  name: string;
  /** 1-based attempt number. */
  attempt: number;
  maxAttempts: number;
  requestId?: string;
}

export type JobHandler<T = unknown> = (data: T, ctx: JobContext) => Promise<void>;

export interface JobDefinition<T = unknown> {
  name: string;
  /** Jobs on one queue share a worker pool, so a backlog of e-mails never delays payment processing. */
  queue: string;
  handler: JobHandler<T>;
  /** Total attempts before the job is dead-lettered. */
  attempts?: number;
  /** Base delay of the exponential backoff between attempts. */
  backoffMs?: number;
  concurrency?: number;
}

export interface EnqueueOptions {
  delayMs?: number;
  /** Deduplicates: a job with the same id that is still queued is not enqueued twice. */
  jobId?: string;
}

/** Correlation metadata carried with every job so its logs join the request that caused it. */
export interface JobMeta {
  requestId?: string;
  enqueuedAt: string;
}

export interface JobEnvelope<T = unknown> {
  data: T;
  meta: JobMeta;
}

/**
 * Every process registers all job definitions (so it can enqueue them); only processes that call
 * `start()` consume. Definitions are fixed once the queue starts.
 */
export interface JobQueue {
  readonly kind: QueueBackend;
  /** Throws once the queue has started: a worker pool is sized from the definitions it starts with. */
  register<T>(definition: JobDefinition<T>): void;
  enqueue<T>(name: string, data: T, options?: EnqueueOptions): Promise<void>;
  /** Idempotent: re-registering a schedule replaces it rather than adding a second one. */
  schedule<T>(name: string, data: T, every: { everyMs: number }): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  counts(): Promise<QueueCounts[]>;
  ping(): Promise<boolean>;
  /** Runs every job due now in this process and returns how many ran; only an in-process queue can. */
  drain?(): Promise<number>;
}

export const DEFAULT_ATTEMPTS = 5;
export const DEFAULT_BACKOFF_MS = 2_000;

/** Queues report counts for every queue a definition names, in registration order. */
export function queueNames(definitions: Iterable<JobDefinition>): string[] {
  return [...new Set([...definitions].map(d => d.queue))];
}

export class JobsAlreadyStartedError extends Error {
  constructor(name: string) {
    super(`Cannot register job "${name}" after the queue has started`);
  }
}

export class UnknownJobError extends Error {
  constructor(name: string) {
    super(`No job definition registered for "${name}"`);
  }
}

/** Thrown by a handler when retrying cannot help (e.g. a rejected recipient); goes straight to the dead-letter queue. */
export class UnrecoverableJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnrecoverableJobError';
  }
}

/** Some backends reserve ':' in custom ids. */
export const safeJobId = (id: string) => id.replace(/:/g, '_');

let shared: JobQueue | undefined;

/** Stores the startup queue once so function modules can enqueue jobs, like `outbox()`. */
export function setJobQueue(queue: JobQueue): void {
  shared = queue;
}

export function jobQueue(): JobQueue {
  if (!shared) throw new Error('Job queue not set: call setJobQueue() at startup');
  return shared;
}
