import { systemActor } from '@storefront/contracts';
import type { Logger } from 'pino';
import type { HandlerContext } from '../../core/events/event-bus';
import type { Wiring } from '../../core/lifecycle';
import type * as ordersModule from '../orders/orders.service';
import type { OrderLocator } from '../orders/orders.service';
import { PermanentGatewayError, type PaymentGateway, type RefundResult } from './gateways/payment-gateway';

// Transitional: this class still receives orders (now a function module) through its constructor.
type OrdersService = typeof ordersModule;

const ACTOR = systemActor('refund-saga');

/**
 * Orchestrates refunds (whole orders or individual lines) across the order, the payment provider and inventory:
 *   1. claim the refund (requested → processing) so only one worker submits it
 *   2. ask the gateway to refund the captured payment
 *   3. settle: complete + restock the refunded units (synchronously or via the refund webhook), or
 *      compensate by returning the order to its previous status.
 * Transient gateway errors release the claim and rethrow so the outbox retries with backoff.
 */
export class RefundSaga {
  constructor(
    private readonly orders: OrdersService,
    private readonly gateway: PaymentGateway,
    private readonly logger: Logger,
  ) {}

  register({ bus }: Wiring): void {
    bus.subscribe('RefundRequested', 'payments.submit-refund', (event, ctx) => this.submit(event.payload.orderId, ctx));
  }

  async submit(orderId: string, ctx: HandlerContext): Promise<void> {
    const submission = await this.orders.claimRefundSubmission(orderId);
    if (!submission) return;

    let result: RefundResult;
    try {
      result = await this.gateway.refund(submission);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (err instanceof PermanentGatewayError || ctx.attempt >= ctx.maxAttempts) {
        await this.fail({ orderId }, reason);
        return;
      }
      await this.orders.retryRefundSubmission(orderId);
      throw err;
    }

    if (result.status === 'processed') await this.orders.completeRefund({ orderId }, { by: ACTOR, gatewayRefundId: result.refundId });
    else if (result.status === 'failed') await this.fail({ orderId }, 'Refund was declined by the payment provider');
    else await this.orders.markRefundPending(orderId, result.refundId);
    this.logger.info({ orderId, refundId: result.refundId, status: result.status }, 'Refund submitted to gateway');
  }

  async fail(locator: OrderLocator, reason: string, by = ACTOR): Promise<void> {
    const order = await this.orders.failRefund(locator, { by, reason });
    this.logger.warn({ orderId: order.id, reason }, 'Refund failed; order restored to previous status');
  }
}
