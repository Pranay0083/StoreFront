import { TooManyRequestsError } from '../../core/errors';
import { logger } from '../../core/logger';
import { backoffDelay } from '../../core/resilience/retry';
import type { LoginAttemptRepository } from './login-attempt.repository';

interface ThrottlePolicy {
  key: (ip: string, email: string) => string;
  /** Failures allowed before any delay applies. */
  freeAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

const IP_EMAIL: ThrottlePolicy = {
  key: (ip, email) => `ip:${ip}|email:${email}`,
  freeAttempts: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 15 * 60_000,
};
const EMAIL: ThrottlePolicy = { key: (_ip, email) => `email:${email}`, freeAttempts: 10, baseDelayMs: 2_000, maxDelayMs: 15 * 60_000 };

/**
 * Per IP+email keeps a single attacker slow without letting them lock the real owner out from
 * another network; the looser per-email policy slows credential stuffing spread across many IPs.
 */
export const LOGIN_THROTTLE_POLICIES: readonly ThrottlePolicy[] = [IP_EMAIL, EMAIL];

export const backoffMs = (failures: number, p: ThrottlePolicy) =>
  failures < p.freeAttempts ? 0 : backoffDelay(failures - p.freeAttempts + 1, { ...p, jitter: 'none' });

export class LoginThrottle {
  constructor(private readonly attempts: LoginAttemptRepository) {}

  async assertAllowed(ip: string, email: string, now = new Date()): Promise<void> {
    const keys = LOGIN_THROTTLE_POLICIES.map(p => p.key(ip, email));
    const records = new Map((await this.attempts.findMany(keys)).map(r => [r.key, r]));
    let waitMs = 0;
    for (const [i, policy] of LOGIN_THROTTLE_POLICIES.entries()) {
      const record = records.get(keys[i]);
      if (!record) continue;
      const until = record.lastFailureAt.getTime() + backoffMs(record.failures, policy);
      waitMs = Math.max(waitMs, until - now.getTime());
    }
    if (waitMs > 0) {
      const seconds = Math.ceil(waitMs / 1000);
      logger.warn({ email, ip, retryAfter: seconds }, 'Login throttled');
      throw new TooManyRequestsError(`Too many failed attempts. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`, seconds);
    }
  }

  async recordFailure(ip: string, email: string, now = new Date()): Promise<void> {
    await Promise.all(LOGIN_THROTTLE_POLICIES.map(p => this.attempts.recordFailure(p.key(ip, email), now)));
  }

  /** Only this network's counter resets: the per-email count is evidence of a spread-out attack the owner's login must not erase. */
  async recordSuccess(ip: string, email: string): Promise<void> {
    await this.attempts.clear(IP_EMAIL.key(ip, email));
  }
}
