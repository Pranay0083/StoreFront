/**
 * Who caused a change, as recorded on order timelines, stock movements, imports, promotions and flags:
 * `user:<id>` for customers, `admin:<id>` for back-office staff, `system:<process>` for automation.
 */
export const customerActor = (userId: string) => `user:${userId}`;
export const staffActor = (userId: string) => `admin:${userId}`;
export const systemActor = (process: string) => `system:${process}`;

/**
 * System processes that act on behalf of the payment provider (its webhook, or a verified checkout
 * callback). The names are stored on order timelines, so they never change.
 */
const PAYMENT_PROCESSES = ['webhook', 'razorpay-verify', 'demo-pay'] as const;
export type PaymentProcess = (typeof PAYMENT_PROCESSES)[number];
export const paymentActor = (process: PaymentProcess) => systemActor(process);

export type ActorKind = 'customer' | 'staff' | 'payment' | 'system';

/** Classifies a recorded actor. Anything without a known prefix was written by staff tooling. */
export function actorKind(by: string): ActorKind {
  const sep = by.indexOf(':');
  const prefix = sep === -1 ? '' : by.slice(0, sep);
  if (prefix === 'user') return 'customer';
  if (prefix === 'system') return (PAYMENT_PROCESSES as readonly string[]).includes(by.slice(sep + 1)) ? 'payment' : 'system';
  return 'staff';
}
