import { backoffDelay } from '../src/core/resilience/retry';
import type { GenerateOptions, LLMProvider, LLMRequest, LLMResponse } from '../src/modules/agent/llm/llm.types';

/** The provider's daily quota (or a wait longer than the run should sit through) is used up. */
export class QuotaExhaustedError extends Error {}

const DURATION = /try again in ((?:\d+(?:\.\d+)?[hms])+)/i;
const UNIT_MS: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1_000 };

/** How long a 429 or 5xx asks us to wait, or null when the error is not worth waiting out. */
export function retryAfterMs(err: unknown, attempt: number): number | null {
  const e = err as { status?: number; headers?: Record<string, string> | Headers; message?: string };
  if (e.status === 429) {
    const header = e.headers instanceof Headers ? e.headers.get('retry-after') : e.headers?.['retry-after'];
    if (header && Number.isFinite(Number(header))) return Number(header) * 1000;
    const spelled = DURATION.exec(e.message ?? '')?.[1];
    if (spelled) return [...spelled.matchAll(/(\d+(?:\.\d+)?)([hms])/g)].reduce((ms, [, n, unit]) => ms + Number(n) * UNIT_MS[unit], 0);
    return backoffDelay(attempt + 1, { baseDelayMs: 2_000, maxDelayMs: Infinity, jitter: 'none' });
  }
  if (e.status && e.status >= 500) return backoffDelay(attempt + 1, { baseDelayMs: 1_000, maxDelayMs: Infinity, jitter: 'none' });
  return null;
}

/**
 * Eval-only decorator that waits out provider rate limits instead of failing the scenario, so a
 * free-tier key can run the whole suite. `overheadMs` is the time spent waiting and on failed
 * attempts, which the runner subtracts from turn latency. It loops itself rather than using
 * `withRetry`, because the wait comes from each error (retry-after) and a long one ends the run.
 */
export class RateLimitedProvider implements LLMProvider {
  overheadMs = 0;
  /** Set once the quota is gone; the agent turns the error into a generic 502, so the runner reads it here. */
  exhausted?: string;

  constructor(
    private readonly inner: LLMProvider,
    private readonly options: { maxAttempts?: number; maxWaitMs?: number; sleep?: (ms: number) => Promise<void> } = {},
  ) {}

  get name() {
    return this.inner.name;
  }

  get model() {
    return this.inner.model;
  }

  async generate(request: LLMRequest, options?: GenerateOptions): Promise<LLMResponse> {
    const sleep = this.options.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)));
    const maxAttempts = this.options.maxAttempts ?? 8;
    for (let attempt = 0; ; attempt++) {
      const started = Date.now();
      try {
        return await this.inner.generate(request, options);
      } catch (err) {
        this.overheadMs += Date.now() - started;
        const wait = retryAfterMs(err, attempt);
        if (wait === null || attempt + 1 >= maxAttempts) throw err;
        if (wait > (this.options.maxWaitMs ?? 15 * 60_000)) {
          this.exhausted = (err as Error).message;
          throw new QuotaExhaustedError(this.exhausted);
        }
        const padded = wait + 250 + Math.random() * 500;
        await sleep(padded);
        this.overheadMs += padded;
      }
    }
  }
}
