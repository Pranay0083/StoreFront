import { paymentActor, type PaymentSetup } from '@storefront/contracts';
import crypto from 'node:crypto';
import type { Logger } from 'pino';
import type { Wiring } from '../../core/lifecycle';
import { BadRequestError, NotFoundError } from '../../core/errors';
import type { AuthUser } from '../../core/http/types';
import type { JobQueue } from '../../core/queue/job-queue';
import type * as ordersModule from '../orders/orders.service';
import type { PaymentGateway } from './gateways/payment-gateway';
import type { RefundSaga } from './refund.saga';
import type { WebhookEventRepository } from './webhook-event.repository';

// Transitional: this class still receives orders (now a function module) through its constructor.
type OrdersService = typeof ordersModule;

const WEBHOOK = paymentActor('webhook');

export interface VerifyPaymentInput {
  orderId: string;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: { entity?: { id: string; order_id: string } };
    refund?: { entity?: { id: string; payment_id: string; status?: string; error_description?: string | null } };
  };
}

export interface WebhookInput {
  rawBody?: Buffer;
  signature?: string;
  eventId?: string;
  payload: RazorpayWebhookPayload;
}

const PROCESS_WEBHOOK_JOB = 'payments.process-webhook';

interface WebhookJob {
  eventId: string;
  payload: RazorpayWebhookPayload;
}

type WebhookStatus = 'accepted' | 'duplicate_ignored';

export class PaymentsService {
  constructor(
    private readonly gateway: PaymentGateway,
    private readonly orders: OrdersService,
    private readonly webhookEvents: WebhookEventRepository,
    private readonly refunds: RefundSaga,
    private readonly jobs: JobQueue,
    private readonly logger: Logger,
  ) {}

  /**
   * Webhooks are acknowledged as soon as they are verified and deduplicated, and processed by a
   * retried job, so slow downstream work never makes the provider time out and resend.
   */
  register({ jobs }: Wiring): void {
    jobs.register<WebhookJob>({
      name: PROCESS_WEBHOOK_JOB,
      queue: 'payments',
      attempts: 8,
      backoffMs: 5_000,
      concurrency: 4,
      handler: job => this.processWebhook(job.payload),
    });
  }

  async createPayment(orderId: string, user: AuthUser): Promise<PaymentSetup> {
    const order = await this.orders.getOwned(orderId, user.id);
    order.assertPayable();

    const session = await this.gateway.createPayment({ orderId: order.id, orderNumber: order.orderNumber, amount: order.total });
    await this.orders.attachPaymentSession(order.id, session.provider, session.gatewayOrderId);
    if (this.gateway.mode === 'simulated') return { mode: 'demo' as const, orderId: order.id, amount: order.total };

    this.logger.info({ orderId: order.id, gatewayOrderId: session.gatewayOrderId }, 'Payment session created');
    return {
      mode: 'razorpay' as const,
      keyId: this.gateway.publicConfig().keyId,
      gatewayOrderId: session.gatewayOrderId,
      amount: session.amount,
      currency: session.currency,
      orderId: order.id,
    };
  }

  async verify(input: VerifyPaymentInput, user: AuthUser) {
    const order = await this.orders.getOwned(input.orderId, user.id);
    const valid =
      order.payment.gatewayOrderId === input.razorpay_order_id &&
      this.gateway.verifyPayment({
        gatewayOrderId: input.razorpay_order_id,
        paymentId: input.razorpay_payment_id,
        signature: input.razorpay_signature,
      });
    if (!valid) {
      this.logger.warn({ orderId: order.id }, 'Invalid payment signature received');
      throw new BadRequestError('Invalid payment signature');
    }
    const result = await this.orders.confirmPayment(
      { orderId: order.id },
      { by: paymentActor('razorpay-verify'), paymentId: input.razorpay_payment_id, provider: this.gateway.name },
    );
    this.logger.info({ orderId: order.id, alreadyProcessed: result.alreadyProcessed }, 'Payment verified');
    return { ok: true, alreadyProcessed: result.alreadyProcessed, order: result.order };
  }

  async demoConfirm(orderId: string, user: AuthUser) {
    if (this.gateway.mode !== 'simulated') throw new BadRequestError('Demo payments are disabled');
    const order = await this.orders.getOwned(orderId, user.id);
    // A replayed confirmation reports the capture it already made, like a real provider's verify would.
    if (!order.isPaymentCaptured) order.assertPayable();
    const result = await this.orders.confirmPayment(
      { orderId },
      { by: paymentActor('demo-pay'), paymentId: `demo_pay_${orderId}`, provider: this.gateway.name },
    );
    return { ok: true, alreadyProcessed: result.alreadyProcessed, order: result.order };
  }

  async handleWebhook({ rawBody, signature, eventId, payload }: WebhookInput): Promise<{ status: WebhookStatus }> {
    if (!signature || !rawBody) throw new BadRequestError('Missing signature');
    if (!this.gateway.verifyWebhook(rawBody, signature)) throw new BadRequestError('Invalid webhook signature');

    const id = eventId || crypto.createHash('sha256').update(rawBody).digest('hex');
    if (!(await this.webhookEvents.recordOnce(id, payload.event))) return { status: 'duplicate_ignored' };

    try {
      await this.jobs.enqueue<WebhookJob>(PROCESS_WEBHOOK_JOB, { eventId: id, payload }, { jobId: `webhook:${id}` });
    } catch (err) {
      // Forget the event so the provider's retry is processed instead of being dropped as a duplicate.
      await this.webhookEvents.forget(id);
      throw err;
    }
    return { status: 'accepted' };
  }

  /**
   * Events about orders this store does not have (another integration on the same provider account,
   * or a deleted order) are acknowledged and logged: retrying cannot make the order appear. Event types
   * the store does not act on are ignored the same way.
   */
  async processWebhook(payload: RazorpayWebhookPayload): Promise<void> {
    try {
      switch (payload.event) {
        case 'payment.captured':
          return await this.onPaymentCaptured(payload);
        case 'refund.processed':
        case 'refund.failed':
          return await this.onRefundSettled(payload);
        default:
          this.logger.debug({ event: payload.event }, 'Ignored webhook event');
      }
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err;
      this.logger.warn({ event: payload.event, error: err.message }, 'Webhook received for unknown order');
    }
  }

  private async onPaymentCaptured(payload: RazorpayWebhookPayload): Promise<void> {
    const payment = payload.payload?.payment?.entity;
    if (!payment) return;
    const result = await this.orders.confirmPayment(
      { gatewayOrderId: payment.order_id },
      { by: WEBHOOK, paymentId: payment.id, provider: this.gateway.name },
    );
    this.logger.info(
      { orderId: result.order.id, gatewayPaymentId: payment.id, alreadyProcessed: result.alreadyProcessed },
      'Payment captured via webhook',
    );
  }

  private async onRefundSettled(payload: RazorpayWebhookPayload): Promise<void> {
    const refund = payload.payload?.refund?.entity;
    if (!refund) return;
    const locator = { gatewayRefundId: refund.id, paymentId: refund.payment_id };
    if (payload.event === 'refund.processed') {
      await this.orders.completeRefund(locator, { by: WEBHOOK, gatewayRefundId: refund.id });
    } else {
      await this.refunds.fail(locator, refund.error_description || 'Refund failed at the payment provider', WEBHOOK);
    }
  }
}
