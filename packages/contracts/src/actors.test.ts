import { describe, expect, it } from 'vitest';
import { actorKind, customerActor, paymentActor, staffActor, systemActor } from './actors';

describe('actorKind', () => {
  it('classifies each actor builder', () => {
    expect(actorKind(customerActor('u1'))).toBe('customer');
    expect(actorKind(staffActor('a1'))).toBe('staff');
    expect(actorKind(systemActor('reservation-expiry'))).toBe('system');
  });

  it('tells the payment provider apart from other automation', () => {
    expect(actorKind(paymentActor('webhook'))).toBe('payment');
    expect(actorKind(paymentActor('razorpay-verify'))).toBe('payment');
    expect(actorKind(paymentActor('demo-pay'))).toBe('payment');
    expect(actorKind(systemActor('refund-saga'))).toBe('system');
  });

  it('treats an unprefixed actor as staff', () => {
    expect(actorKind('ops-script')).toBe('staff');
  });
});
