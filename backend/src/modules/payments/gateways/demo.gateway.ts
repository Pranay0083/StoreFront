import { CURRENCY } from '@storefront/contracts';
import { moduleLogger } from '../../../core/logger';
import type { PaymentGateway, PaymentSession, PaymentSessionRequest, RefundRequest, RefundResult } from './payment-gateway';
import { verifyHmacSignature } from './signature';

const log = moduleLogger('payments.gateway.demo');

/** Keyless gateway that exercises the same order, payment and refund lifecycle as a real provider. */
export function demoGateway(webhookSecret = '') {
  return {
    name: 'demo' as const,
    mode: 'simulated' as const,

    publicConfig: () => ({ mode: 'demo' as const, keyId: null }),

    async createPayment(request: PaymentSessionRequest): Promise<PaymentSession> {
      log.debug(
        { orderId: request.orderId, amount: request.amount },
        'Demo: payment session ready (no provider order, nothing is charged)',
      );
      return { provider: 'demo', amount: request.amount, currency: CURRENCY };
    },

    /** The demo has no client-side checkout, so there is never a provider signature to accept. */
    verifyPayment: (): boolean => false,

    async refund(request: RefundRequest): Promise<RefundResult> {
      log.debug({ orderId: request.orderId, refundId: request.refundId, amount: request.amount }, 'Demo: refund settled immediately');
      return { refundId: `demo_rfnd_${request.refundId}`, status: 'processed' };
    },

    verifyWebhook: (rawBody: Buffer, signature: string): boolean => verifyHmacSignature(webhookSecret, rawBody, signature),
  } satisfies PaymentGateway;
}
