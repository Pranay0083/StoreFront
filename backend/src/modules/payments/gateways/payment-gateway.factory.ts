import { demoGateway } from './demo.gateway';
import type { PaymentGateway } from './payment-gateway';
import { razorpayGateway, type RazorpayConfig } from './razorpay.gateway';

/** Razorpay when both keys are configured, otherwise the keyless demo gateway. */
export function createPaymentGateway(config: RazorpayConfig): PaymentGateway {
  if (config.keyId && config.keySecret) return razorpayGateway(config);
  return demoGateway(config.webhookSecret);
}

let current: PaymentGateway | undefined;

/** Stores the gateway once at startup, like `config()` and `outbox()`. */
export function setPaymentGateway(gateway: PaymentGateway): void {
  current = gateway;
}

export function paymentGateway(): PaymentGateway {
  if (!current) throw new Error('Payment gateway not set: call setPaymentGateway() at startup');
  return current;
}
