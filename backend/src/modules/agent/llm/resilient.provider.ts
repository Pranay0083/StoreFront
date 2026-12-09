import { moduleLogger } from '../../../core/logger';
import { CircuitBreaker } from '../../../core/resilience/circuit-breaker';
import { isTransientError, withRetry } from '../../../core/resilience/retry';
import type { GenerateOptions, LLMProvider, LLMRequest, LLMResponse } from './llm.types';

const log = moduleLogger('agent.llm');

interface ResilienceOptions {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  breaker?: CircuitBreaker;
  sleep?: (ms: number) => Promise<void>;
}

export interface ResilientLLMProvider extends LLMProvider {
  readonly breaker: CircuitBreaker;
}

const isRateLimited = (err: unknown) => (err as { status?: number })?.status === 429;

const isAbort = (err: unknown) =>
  (err as { name?: string })?.name === 'AbortError' || (err as { name?: string })?.name === 'APIUserAbortError';

/**
 * Retry with backoff and a circuit breaker around a vendor adapter. A streamed call is only retried
 * while no text has reached the caller, so a client never sees duplicated tokens.
 */
export function resilientProvider(inner: LLMProvider, options: ResilienceOptions = {}): ResilientLLMProvider {
  const breaker =
    options.breaker ??
    new CircuitBreaker({
      name: `llm:${inner.name}`,
      failureThreshold: 5,
      resetTimeoutMs: 30_000,
      // A rate limit (429) means the vendor is up but this account is over its quota: retrying later helps,
      // shutting every shopper out for the reset timeout does not, so it never counts toward opening.
      isFailure: err => isTransientError(err) && !isAbort(err) && !isRateLimited(err),
    });

  return {
    name: inner.name,
    model: inner.model,
    breaker,
    generate(request: LLMRequest, generateOptions: GenerateOptions = {}): Promise<LLMResponse> {
      let streamed = false;
      const tracked: GenerateOptions = generateOptions.onText
        ? {
            ...generateOptions,
            onText: delta => {
              streamed = true;
              generateOptions.onText!(delta);
            },
          }
        : generateOptions;
      return withRetry(() => breaker.execute(() => inner.generate(request, tracked)), {
        retries: options.retries ?? 2,
        baseDelayMs: options.baseDelayMs ?? 500,
        maxDelayMs: options.maxDelayMs ?? 4_000,
        shouldRetry: err => !streamed && !isAbort(err) && !generateOptions.signal?.aborted && isTransientError(err),
        onRetry: (err, attempt, delayMs) =>
          log.debug(
            { provider: inner.name, attempt, delayMs, status: (err as { status?: number })?.status ?? null },
            'LLM: call failed before any text was streamed, retrying',
          ),
        sleep: options.sleep,
      });
    },
  };
}
