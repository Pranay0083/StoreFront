import { DemoGateway } from './demo.gateway';
import type { PaymentGateway } from './payment-gateway';
import { RazorpayGateway, type RazorpayConfig } from './razorpay.gateway';

export function createPaymentGateway(config: RazorpayConfig): PaymentGateway {
  if (config.keyId && config.keySecret) return new RazorpayGateway(config);
  return new DemoGateway(config.webhookSecret);
}
