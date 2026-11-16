import { describe, expect, it } from 'vitest';
import { maxLineQty, MAX_LINE_QTY } from './cart';
import { ADMIN_ORDER_ACTIONS, ORDER_STATUSES, canTransition, refundableAmount, returnEligibility } from './orders';

describe('order transitions', () => {
  it('treats refunded as terminal and lets partially refunded orders return more items', () => {
    for (const next of ORDER_STATUSES) expect(canTransition('refunded', next)).toBe(false);
    expect(canTransition('partially_refunded', 'refund_requested')).toBe(true);
    expect(canTransition('refund_requested', 'partially_refunded')).toBe(true);
    expect(canTransition('partially_refunded', 'shipped')).toBe(false);
    expect(canTransition('refunded', 'paid')).toBe(false);
    expect(canTransition('created', 'paid')).toBe(true);
  });

  it('routes every paid order through the refund saga instead of cancellation', () => {
    for (const status of ['paid', 'packed', 'delivered'] as const) {
      expect(canTransition(status, 'cancelled')).toBe(false);
      expect(canTransition(status, 'refund_requested')).toBe(true);
    }
    expect(canTransition('paid', 'refunded')).toBe(false);
  });

  it('only exposes admin actions that the lifecycle allows', () => {
    for (const status of ORDER_STATUSES) {
      for (const next of ADMIN_ORDER_ACTIONS[status]) expect(canTransition(status, next)).toBe(true);
      expect(ADMIN_ORDER_ACTIONS[status]).not.toContain('paid');
      expect(ADMIN_ORDER_ACTIONS[status]).not.toContain('refunded');
    }
  });
});

describe('refundableAmount', () => {
  it('returns exactly the line total however the units are refunded', () => {
    const line = { lineTotal: 100_001, qty: 3 };
    expect(refundableAmount(line, 0, 3)).toBe(100_001);
    const steps = [refundableAmount(line, 0, 1), refundableAmount(line, 1, 1), refundableAmount(line, 2, 1)];
    expect(steps).toEqual([33_334, 33_334, 33_333]);
    expect(refundableAmount(line, 0, 2) + refundableAmount(line, 2, 1)).toBe(100_001);
    expect(refundableAmount(line, 0, 1) + refundableAmount(line, 1, 2)).toBe(100_001);
  });

  it('handles lines that were discounted to zero', () => {
    expect(refundableAmount({ lineTotal: 0, qty: 2 }, 0, 2)).toBe(0);
  });
});

describe('returnEligibility', () => {
  const day = 24 * 60 * 60 * 1000;
  const delivered = '2026-01-01T00:00:00.000Z';
  const now = (days: number) => new Date(Date.parse(delivered) + days * day);
  const history = [{ to: 'delivered' as const, at: delivered }];

  it('reads the delivery date from the history when deliveredAt was never stored', () => {
    expect(returnEligibility({ status: 'delivered', statusHistory: history }, now(6))).toBe('eligible');
    expect(returnEligibility({ status: 'delivered', statusHistory: history }, now(8))).toBe('window_closed');
    expect(returnEligibility({ status: 'delivered', deliveredAt: delivered, statusHistory: [] }, now(8))).toBe('window_closed');
    expect(returnEligibility({ status: 'shipped', statusHistory: [] }, now(0))).toBe('not_delivered');
  });
});

describe('maxLineQty', () => {
  it('caps a line at the per-line limit, or at the stock when there is less', () => {
    expect(maxLineQty()).toBe(MAX_LINE_QTY);
    expect(maxLineQty(MAX_LINE_QTY + 5)).toBe(MAX_LINE_QTY);
    expect(maxLineQty(3)).toBe(3);
    expect(maxLineQty(0)).toBe(1);
  });
});
