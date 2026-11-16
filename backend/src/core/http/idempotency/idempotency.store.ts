import { isDuplicateKeyError } from '../../persistence/mongo-errors';
import { IDEMPOTENCY_LOCK_TIMEOUT_MS, IdempotencyModel, type IdempotencyRecord } from './idempotency.model';

export type BeginResult = { acquired: true } | { acquired: false; existing: IdempotencyRecord };

/** Storage port for idempotency keys: Mongo by default, Redis when available. */
export interface IdempotencyStorage {
  begin(id: string, requestHash: string, now?: Date): Promise<BeginResult>;
  complete(id: string, responseStatus: number, responseBody: unknown): Promise<void>;
  release(id: string): Promise<void>;
}

export class IdempotencyStore implements IdempotencyStorage {
  constructor(private readonly lockTimeoutMs = IDEMPOTENCY_LOCK_TIMEOUT_MS) {}

  /**
   * Claims the key for this request. A key left in progress by a request that died is taken over
   * once its lock is older than the timeout, so a crashed request cannot block retries for a day.
   */
  async begin(id: string, requestHash: string, now = new Date()): Promise<BeginResult> {
    try {
      await IdempotencyModel.create({ _id: id, requestHash, status: 'in_progress', lockedAt: now, createdAt: now });
      return { acquired: true };
    } catch (e) {
      if (!isDuplicateKeyError(e)) throw e;
    }
    const takenOver = await IdempotencyModel.findOneAndUpdate(
      { _id: id, requestHash, status: 'in_progress', lockedAt: { $lt: new Date(now.getTime() - this.lockTimeoutMs) } },
      { $set: { lockedAt: now } },
    ).lean();
    if (takenOver) return { acquired: true };
    const existing = await IdempotencyModel.findById(id).lean<IdempotencyRecord>();
    if (!existing) return this.begin(id, requestHash, now);
    return { acquired: false, existing };
  }

  async complete(id: string, responseStatus: number, responseBody: unknown): Promise<void> {
    await IdempotencyModel.updateOne({ _id: id }, { $set: { status: 'completed', responseStatus, responseBody } });
  }

  async release(id: string): Promise<void> {
    await IdempotencyModel.deleteOne({ _id: id, status: 'in_progress' });
  }
}
