import { systemActor } from '@storefront/contracts';
import type { EventBus, HandlerContext } from '../../core/events/event-bus';
import { moduleLogger } from '../../core/logger';
import * as orders from '../orders/orders.service';
import type { OrderLocator } from '../orders/orders.service';
import { paymentGateway } from './gateways/payment-gateway.factory';
import { PermanentGatewayError, type PaymentGateway, type RefundResult } from './gateways/payment-gateway';

/*
 * Orchestrates refunds (whole orders or individual lines) across the order, the payment provider and inventory:
 *   1. claim the refund (requested → processing) so only one worker submits it
 *   2. ask the gateway to refund the captured payment
 *   3. settle: complete + restock the refunded units (synchronously or via the refund webhook), or
 *      compensate by returning the order to its previous status.
 * Transient gateway errors release the claim and rethrow so the outbox retries with backoff.
 */

const log = moduleLogger('payments.refunds');

const ACTOR = systemActor('refund-saga');

/** `gateway` is for tests; by default the one set at startup is used. */
export function registerRefundSaga(bus: EventBus, gateway?: PaymentGateway): void {
  bus.subscribe('RefundRequested', 'payments.submit-refund', (event, ctx) => submit(event.payload.orderId, ctx, gateway));
}

export async function submit(orderId: string, ctx: HandlerContext, gateway: PaymentGateway = paymentGateway()): Promise<void> {
  log.debug({ orderId, attempt: ctx.attempt, maxAttempts: ctx.maxAttempts }, 'Refund: got RefundRequested, claiming the submission');
  const submission = await orders.claimRefundSubmission(orderId);
  if (!submission) {
    log.debug({ orderId }, 'Refund: nothing to submit, another worker has it or it is already settled');
    return;
  }

  let result: RefundResult;
  try {
    log.debug({ orderId, refundId: submission.refundId, amount: submission.amount }, 'Refund: asking the gateway to refund the payment');
    result = await gateway.refund(submission);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (err instanceof PermanentGatewayError || ctx.attempt >= ctx.maxAttempts) {
      log.debug(
        { orderId, permanent: err instanceof PermanentGatewayError },
        'Refund: gateway error that retrying cannot fix, compensating',
      );
      await fail({ orderId }, reason);
      return;
    }
    log.debug({ orderId, attempt: ctx.attempt }, 'Refund: transient gateway error, releasing the claim so the delivery is retried');
    await orders.retryRefundSubmission(orderId);
    throw err;
  }

  log.debug({ orderId, gatewayRefundId: result.refundId, status: result.status }, 'Refund: gateway answered, settling the order');
  if (result.status === 'processed') await orders.completeRefund({ orderId }, { by: ACTOR, gatewayRefundId: result.refundId });
  else if (result.status === 'failed') await fail({ orderId }, 'Refund was declined by the payment provider');
  else await orders.markRefundPending(orderId, result.refundId);
  log.info({ orderId, refundId: result.refundId, status: result.status }, 'Refund submitted to gateway');
}

/** Compensates a refund that will not happen: the order goes back to the status it had before. */
export async function fail(locator: OrderLocator, reason: string, by = ACTOR): Promise<void> {
  log.debug({ locator, by }, 'Refund: failing the refund and restoring the order');
  const order = await orders.failRefund(locator, { by, reason });
  log.warn({ orderId: order.id, reason }, 'Refund failed; order restored to previous status');
}
