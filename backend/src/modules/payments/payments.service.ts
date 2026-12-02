import { paymentActor, type PaymentSetup } from '@storefront/contracts';
import crypto from 'node:crypto';
import { BadRequestError, NotFoundError } from '../../core/errors';
import type { AuthUser } from '../../core/http/types';
import type { Wiring } from '../../core/lifecycle';
import { moduleLogger } from '../../core/logger';
import { jobQueue, type JobQueue } from '../../core/queue/job-queue';
import * as orders from '../orders/orders.service';
import type { PaymentGateway } from './gateways/payment-gateway';
import { paymentGateway } from './gateways/payment-gateway.factory';
import * as refundSaga from './refund.saga';
import * as webhookEvents from './webhook-event.repository';

/*
 * Taking payments: start a provider checkout, verify what the shopper's browser reports back, confirm
 * demo payments, and accept the provider's webhooks. Signatures, key secrets and the webhook secret are
 * never logged; only order, payment and refund ids and statuses are.
 */

const log = moduleLogger('payments');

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

/** What webhook intake works with; tests pass their own, the app uses the ones set at startup. */
export interface WebhookDeps {
  gateway: PaymentGateway;
  jobs: JobQueue;
}

const startupDeps = (): WebhookDeps => ({ gateway: paymentGateway(), jobs: jobQueue() });

/**
 * Webhooks are acknowledged as soon as they are verified and deduplicated, and processed by a
 * retried job, so slow downstream work never makes the provider time out and resend.
 */
export function registerPaymentJobs({ jobs }: Wiring, gateway?: PaymentGateway): void {
  jobs.register<WebhookJob>({
    name: PROCESS_WEBHOOK_JOB,
    queue: 'payments',
    attempts: 8,
    backoffMs: 5_000,
    concurrency: 4,
    handler: job => processWebhook(job.payload, gateway),
  });
}

export async function createPayment(orderId: string, user: AuthUser, gateway: PaymentGateway = paymentGateway()): Promise<PaymentSetup> {
  log.debug({ orderId, userId: user.id, gateway: gateway.name }, 'Create payment: got the request, loading the order');
  const order = await orders.getOwned(orderId, user.id);
  order.assertPayable();

  const session = await gateway.createPayment({ orderId: order.id, orderNumber: order.orderNumber, amount: order.total });
  await orders.attachPaymentSession(order.id, session.provider, session.gatewayOrderId);
  if (gateway.mode === 'simulated') {
    log.debug({ orderId: order.id, amount: order.total }, 'Create payment: demo session, the shopper confirms it in the app');
    return { mode: 'demo' as const, orderId: order.id, amount: order.total };
  }

  log.info({ orderId: order.id, gatewayOrderId: session.gatewayOrderId }, 'Payment session created');
  return {
    mode: 'razorpay' as const,
    keyId: gateway.publicConfig().keyId,
    gatewayOrderId: session.gatewayOrderId,
    amount: session.amount,
    currency: session.currency,
    orderId: order.id,
  };
}

export async function verify(input: VerifyPaymentInput, user: AuthUser, gateway: PaymentGateway = paymentGateway()) {
  log.debug(
    { orderId: input.orderId, gatewayOrderId: input.razorpay_order_id, paymentId: input.razorpay_payment_id },
    'Verify payment: got the checkout result, checking it belongs to the order and its signature',
  );
  const order = await orders.getOwned(input.orderId, user.id);
  const valid =
    order.payment.gatewayOrderId === input.razorpay_order_id &&
    gateway.verifyPayment({
      gatewayOrderId: input.razorpay_order_id,
      paymentId: input.razorpay_payment_id,
      signature: input.razorpay_signature,
    });
  if (!valid) {
    log.warn({ orderId: order.id }, 'Invalid payment signature received');
    throw new BadRequestError('Invalid payment signature');
  }
  log.debug({ orderId: order.id }, 'Verify payment: signature valid, confirming the payment');
  const result = await orders.confirmPayment(
    { orderId: order.id },
    { by: paymentActor('razorpay-verify'), paymentId: input.razorpay_payment_id, provider: gateway.name },
  );
  log.info({ orderId: order.id, alreadyProcessed: result.alreadyProcessed }, 'Payment verified');
  return { ok: true, alreadyProcessed: result.alreadyProcessed, order: result.order };
}

export async function demoConfirm(orderId: string, user: AuthUser, gateway: PaymentGateway = paymentGateway()) {
  log.debug({ orderId, userId: user.id }, 'Demo confirm: got the request');
  if (gateway.mode !== 'simulated') throw new BadRequestError('Demo payments are disabled');
  const order = await orders.getOwned(orderId, user.id);
  // A replayed confirmation reports the capture it already made, like a real provider's verify would.
  if (!order.isPaymentCaptured) order.assertPayable();
  const result = await orders.confirmPayment(
    { orderId },
    { by: paymentActor('demo-pay'), paymentId: `demo_pay_${orderId}`, provider: gateway.name },
  );
  log.debug({ orderId, alreadyProcessed: result.alreadyProcessed }, 'Demo confirm: done');
  return { ok: true, alreadyProcessed: result.alreadyProcessed, order: result.order };
}

export async function handleWebhook(
  { rawBody, signature, eventId, payload }: WebhookInput,
  { gateway, jobs }: WebhookDeps = startupDeps(),
): Promise<{ status: WebhookStatus }> {
  log.debug({ event: payload.event, eventId: eventId ?? null, hasSignature: !!signature }, 'Webhook: got a delivery');
  if (!signature || !rawBody) {
    log.debug({ event: payload.event }, 'Webhook: rejected, no signature or no raw body');
    throw new BadRequestError('Missing signature');
  }
  if (!gateway.verifyWebhook(rawBody, signature)) {
    log.debug({ event: payload.event }, 'Webhook: rejected, the signature does not match the raw body');
    throw new BadRequestError('Invalid webhook signature');
  }

  const id = eventId || crypto.createHash('sha256').update(rawBody).digest('hex');
  if (!(await webhookEvents.recordOnce(id, payload.event))) {
    log.debug({ eventId: id, event: payload.event }, 'Webhook: duplicate delivery, acknowledged and ignored');
    return { status: 'duplicate_ignored' };
  }

  try {
    await jobs.enqueue<WebhookJob>(PROCESS_WEBHOOK_JOB, { eventId: id, payload }, { jobId: `webhook:${id}` });
  } catch (err) {
    // Forget the event so the provider's retry is processed instead of being dropped as a duplicate.
    log.debug({ eventId: id }, 'Webhook: could not queue the event, forgetting it so the provider’s retry gets through');
    await webhookEvents.forget(id);
    throw err;
  }
  log.debug({ eventId: id, event: payload.event }, 'Webhook: verified and queued for processing');
  return { status: 'accepted' };
}

/**
 * Events about orders this store does not have (another integration on the same provider account,
 * or a deleted order) are acknowledged and logged: retrying cannot make the order appear. Event types
 * the store does not act on are ignored the same way.
 */
export async function processWebhook(payload: RazorpayWebhookPayload, gateway: PaymentGateway = paymentGateway()): Promise<void> {
  log.debug({ event: payload.event }, 'Webhook job: processing the event');
  try {
    switch (payload.event) {
      case 'payment.captured':
        return await onPaymentCaptured(payload, gateway);
      case 'refund.processed':
      case 'refund.failed':
        return await onRefundSettled(payload);
      default:
        log.debug({ event: payload.event }, 'Ignored webhook event');
    }
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
    log.warn({ event: payload.event, error: err.message }, 'Webhook received for unknown order');
  }
}

async function onPaymentCaptured(payload: RazorpayWebhookPayload, gateway: PaymentGateway): Promise<void> {
  const payment = payload.payload?.payment?.entity;
  if (!payment) {
    log.debug('Webhook job: payment.captured without a payment entity, nothing to do');
    return;
  }
  log.debug({ gatewayOrderId: payment.order_id, gatewayPaymentId: payment.id }, 'Webhook job: confirming the captured payment');
  const result = await orders.confirmPayment(
    { gatewayOrderId: payment.order_id },
    { by: WEBHOOK, paymentId: payment.id, provider: gateway.name },
  );
  log.info(
    { orderId: result.order.id, gatewayPaymentId: payment.id, alreadyProcessed: result.alreadyProcessed },
    'Payment captured via webhook',
  );
}

async function onRefundSettled(payload: RazorpayWebhookPayload): Promise<void> {
  const refund = payload.payload?.refund?.entity;
  if (!refund) {
    log.debug({ event: payload.event }, 'Webhook job: refund event without a refund entity, nothing to do');
    return;
  }
  const locator = { gatewayRefundId: refund.id, paymentId: refund.payment_id };
  log.debug({ event: payload.event, gatewayRefundId: refund.id }, 'Webhook job: settling the refund');
  if (payload.event === 'refund.processed') {
    await orders.completeRefund(locator, { by: WEBHOOK, gatewayRefundId: refund.id });
  } else {
    await refundSaga.fail(locator, refund.error_description || 'Refund failed at the payment provider', WEBHOOK);
  }
}
