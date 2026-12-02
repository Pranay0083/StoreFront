import mongoose, { type ClientSession } from 'mongoose';
import { withRetry } from '../resilience/retry';

export type Session = ClientSession;

export interface TransactionRetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

const DEFAULT_RETRY_POLICY: TransactionRetryPolicy = { maxAttempts: 25, baseDelayMs: 8, maxDelayMs: 250 };

const TRANSIENT = 'TransientTransactionError';
const UNKNOWN_COMMIT = 'UnknownTransactionCommitResult';

const commitHooks = new WeakMap<Session, Array<() => void>>();

/**
 * Runs `hook` once the transaction `session` belongs to has committed; never if it aborts. Outside a
 * TransactionRunner transaction it runs right away.
 */
export function afterCommit(session: Session, hook: () => void): void {
  const hooks = commitHooks.get(session);
  if (hooks) hooks.push(hook);
  else hook();
}

const hasLabel = (err: unknown, label: string) =>
  typeof (err as { hasErrorLabel?: unknown })?.hasErrorLabel === 'function' &&
  (err as { hasErrorLabel(l: string): boolean }).hasErrorLabel(label);

/**
 * Runs work inside a MongoDB multi-document transaction, retrying transient failures such as write
 * conflicts between concurrent checkouts. Unlike the driver's withTransaction, which retries
 * immediately, retries back off with full jitter so a hot document is not hammered by every loser
 * at once. Callbacks must rebuild all in-memory state from what they read inside the session.
 */
export class TransactionRunner {
  constructor(
    private readonly policy: TransactionRetryPolicy = DEFAULT_RETRY_POLICY,
    private readonly random: () => number = Math.random,
  ) {}

  async run<T>(work: (session: Session) => Promise<T>): Promise<T> {
    const { maxAttempts, baseDelayMs, maxDelayMs } = this.policy;
    const session = await mongoose.startSession();
    try {
      return await withRetry(
        async () => {
          session.startTransaction({ readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
          const hooks: Array<() => void> = [];
          commitHooks.set(session, hooks);
          try {
            const result = await work(session);
            await this.commit(session);
            commitHooks.delete(session);
            for (const hook of hooks) hook();
            return result;
          } catch (err) {
            commitHooks.delete(session);
            if (session.inTransaction()) await session.abortTransaction().catch(() => undefined);
            throw err;
          }
        },
        { retries: maxAttempts - 1, baseDelayMs, maxDelayMs, random: this.random, shouldRetry: err => hasLabel(err, TRANSIENT) },
      );
    } finally {
      await session.endSession();
    }
  }

  private async commit(session: Session): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await session.commitTransaction();
      } catch (err) {
        if (!hasLabel(err, UNKNOWN_COMMIT) || attempt >= this.policy.maxAttempts) throw err;
      }
    }
  }
}

let shared: TransactionRunner | undefined;

/** Stores the process's transaction runner once at startup, like `config()` and `outbox()`. */
export function setTransactionRunner(runner: TransactionRunner): void {
  shared = runner;
}

/** Runs `work` in a MongoDB transaction with the startup runner (see `TransactionRunner.run`). */
export function inTransaction<T>(work: (session: Session) => Promise<T>): Promise<T> {
  if (!shared) throw new Error('Transaction runner not set: call setTransactionRunner() at startup');
  return shared.run(work);
}
