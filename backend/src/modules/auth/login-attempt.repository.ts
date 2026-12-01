import { moduleLogger } from '../../core/logger';
import { LoginAttemptModel, type LoginAttemptRecord } from './login-attempt.model';

const FORGET_AFTER_MS = 24 * 60 * 60 * 1000;
const log = moduleLogger('auth.login-attempts');

/** Keys look like `ip:1.2.3.4|email:a@b.c`; logs show only which policy they belong to, not the address. */
const policyOf = (key: string) => (key.startsWith('ip:') ? 'ip+email' : 'email');

export async function findMany(keys: string[]): Promise<LoginAttemptRecord[]> {
  log.debug({ policies: keys.map(policyOf) }, 'DB loginattempts.find: loading failure counters');
  const records = await LoginAttemptModel.find({ key: { $in: keys } }).lean<LoginAttemptRecord[]>();
  log.debug({ found: records.map(r => ({ policy: policyOf(r.key), failures: r.failures })) }, 'DB loginattempts.find: done');
  return records;
}

export async function recordFailure(key: string, at: Date): Promise<void> {
  log.debug({ policy: policyOf(key) }, 'DB loginattempts.updateOne: incrementing the failure counter');
  await LoginAttemptModel.updateOne(
    { key },
    { $inc: { failures: 1 }, $set: { lastFailureAt: at, expireAt: new Date(at.getTime() + FORGET_AFTER_MS) } },
    { upsert: true },
  );
}

export async function clear(key: string): Promise<void> {
  log.debug({ policy: policyOf(key) }, 'DB loginattempts.deleteOne: clearing the failure counter');
  await LoginAttemptModel.deleteOne({ key });
}
