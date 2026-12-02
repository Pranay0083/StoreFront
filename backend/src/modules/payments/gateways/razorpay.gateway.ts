import { CURRENCY } from '@storefront/contracts';
import Razorpay from 'razorpay';
import { moduleLogger } from '../../../core/logger';
import {
  PermanentGatewayError,
  type PaymentGateway,
  type PaymentSession,
  type PaymentSessionRequest,
  type PaymentVerification,
  type RefundRequest,
  type RefundResult,
} from './payment-gateway';
import { verifyHmacSignature } from './signature';

const log = moduleLogger('payments.gateway.razorpay');

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

/** The subset of the Razorpay SDK this gateway uses; injectable for tests. */
export interface RazorpayClient {
  orders: { create(params: Record<string, unknown>): Promise<{ id: string; amount: number | string }> };
  payments: { refund(paymentId: string, params: Record<string, unknown>): Promise<{ id: string; status: string }> };
}

const sdkClient = (config: RazorpayConfig) =>
  new Razorpay({ key_id: config.keyId, key_secret: config.keySecret }) as unknown as RazorpayClient;

/** Hosted Razorpay checkout. Secrets stay in this closure and are never logged. */
export function razorpayGateway(config: RazorpayConfig, client: RazorpayClient = sdkClient(config)) {
  return {
    name: 'razorpay' as const,
    mode: 'hosted' as const,

    publicConfig: () => ({ mode: 'razorpay' as const, keyId: config.keyId }),

    async createPayment(request: PaymentSessionRequest): Promise<PaymentSession> {
      log.debug({ orderId: request.orderId, amount: request.amount }, 'Razorpay orders.create: creating the provider order');
      const order = await client.orders.create({
        amount: request.amount,
        currency: CURRENCY,
        receipt: request.orderNumber.slice(0, 40),
        payment_capture: true,
        notes: { orderId: request.orderId },
      });
      log.debug({ orderId: request.orderId, gatewayOrderId: order.id }, 'Razorpay orders.create: done');
      return { provider: 'razorpay', gatewayOrderId: order.id, amount: Number(order.amount), currency: CURRENCY };
    },

    verifyPayment: (input: PaymentVerification): boolean =>
      verifyHmacSignature(config.keySecret, `${input.gatewayOrderId}|${input.paymentId}`, input.signature),

    async refund(request: RefundRequest): Promise<RefundResult> {
      log.debug(
        { orderId: request.orderId, refundId: request.refundId, paymentId: request.paymentId, amount: request.amount },
        'Razorpay payments.refund: requesting the refund',
      );
      try {
        const refund = await client.payments.refund(request.paymentId, {
          amount: request.amount,
          speed: 'normal',
          receipt: `rf_${request.refundId}`.slice(0, 40),
          notes: { orderId: request.orderId, orderNumber: request.orderNumber, refundId: request.refundId },
        });
        const status = refund.status === 'processed' || refund.status === 'failed' ? refund.status : 'pending';
        log.debug({ orderId: request.orderId, gatewayRefundId: refund.id, status }, 'Razorpay payments.refund: done');
        return { refundId: refund.id, status };
      } catch (err) {
        const statusCode = (err as { statusCode?: number }).statusCode;
        if (statusCode && statusCode >= 400 && statusCode < 500) {
          const description = (err as { error?: { description?: string } }).error?.description;
          log.debug({ orderId: request.orderId, statusCode }, 'Razorpay payments.refund: rejected for good (4xx)');
          throw new PermanentGatewayError(description ?? `Refund rejected by Razorpay (${statusCode})`);
        }
        log.debug({ orderId: request.orderId, statusCode: statusCode ?? null }, 'Razorpay payments.refund: failed, may be retried');
        throw err;
      }
    },

    verifyWebhook: (rawBody: Buffer, signature: string): boolean => verifyHmacSignature(config.webhookSecret, rawBody, signature),
  } satisfies PaymentGateway;
}
