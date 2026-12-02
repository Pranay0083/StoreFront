import { moduleLogger } from '../../../core/logger';
import { CircuitBreaker, CircuitOpenError } from '../../../core/resilience/circuit-breaker';
import { isConnectionError, isTransientError, withRetry, type RetryOptions } from '../../../core/resilience/retry';
import { PermanentGatewayError, type PaymentGateway } from './payment-gateway';

const log = moduleLogger('payments.gateway');

type GatewayRetryPolicy = Omit<RetryOptions, 'shouldRetry'>;

const DEFAULT_GATEWAY_RETRY: GatewayRetryPolicy = { retries: 2, baseDelayMs: 200, maxDelayMs: 2_000, jitter: 'full' };

/** A rejection (bad request, auth, permanent refund error) means the provider is up; only outages trip the breaker. */
const isGatewayOutage = (err: unknown): boolean =>
  !(err instanceof PermanentGatewayError) && (isConnectionError(err) || isTransientError(err) || statusOf(err) === undefined);

const statusOf = (err: unknown) => (err as { statusCode?: number })?.statusCode;

export function gatewayBreaker(name: string, onStateChange?: ConstructorParameters<typeof CircuitBreaker>[0]['onStateChange']) {
  return new CircuitBreaker({ name, failureThreshold: 5, resetTimeoutMs: 30_000, isFailure: isGatewayOutage, onStateChange });
}

export interface ResilientPaymentGateway extends PaymentGateway {
  readonly breaker: CircuitBreaker;
}

const logRetry = (call: string) => (err: unknown, attempt: number, delayMs: number) =>
  log.debug({ call, attempt, delayMs, statusCode: statusOf(err) ?? null }, 'Gateway: call failed, retrying');

/**
 * Retries and a circuit breaker around provider calls. Order creation is safe to
 * retry on any transient failure; refunds are not idempotent at the provider, so they are only
 * retried when the request provably never left this process (connection errors).
 */
export function resilientGateway(
  inner: PaymentGateway,
  breaker: CircuitBreaker,
  retry: GatewayRetryPolicy = DEFAULT_GATEWAY_RETRY,
): ResilientPaymentGateway {
  return {
    name: inner.name,
    mode: inner.mode,
    breaker,
    publicConfig: () => inner.publicConfig(),
    verifyPayment: input => inner.verifyPayment(input),
    verifyWebhook: (rawBody, signature) => inner.verifyWebhook(rawBody, signature),
    createPayment: request =>
      withRetry(() => breaker.execute(() => inner.createPayment(request)), {
        onRetry: logRetry('createPayment'),
        ...retry,
        shouldRetry: err => !(err instanceof CircuitOpenError) && isTransientError(err),
      }),
    refund: request =>
      withRetry(() => breaker.execute(() => inner.refund(request)), {
        onRetry: logRetry('refund'),
        ...retry,
        shouldRetry: err => !(err instanceof CircuitOpenError) && isConnectionError(err),
      }),
  };
}
