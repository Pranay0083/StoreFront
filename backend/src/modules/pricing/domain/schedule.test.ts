import type { ConditionSpec } from '@storefront/contracts';
import { describe, expect, it } from 'vitest';
import { closedReason, nextChangeAt, scheduleAllows } from './schedule';

// Friday 30 Oct 2026, 10:00 IST.
const FRI_10_IST = new Date('2026-10-30T04:30:00Z');
const HOUR = 3_600_000;

describe('promotion schedule', () => {
  it('reads only the clock from a condition tree', () => {
    const friday: ConditionSpec = { type: 'dateWindow', daysOfWeek: [5] };
    expect(scheduleAllows(friday, FRI_10_IST)).toBe(true);
    expect(scheduleAllows({ type: 'dateWindow', daysOfWeek: [6] }, FRI_10_IST)).toBe(false);
    expect(scheduleAllows({ type: 'all', conditions: [{ type: 'minSubtotal', amount: 1 }, friday] }, FRI_10_IST)).toBe(true);
    expect(scheduleAllows({ type: 'not', condition: friday }, FRI_10_IST)).toBe(false);
    // A spend or segment rule is the shopper's to meet, not a reason to hide the offer.
    expect(scheduleAllows({ type: 'not', condition: { type: 'customerSegment', segment: 'guest' } }, FRI_10_IST)).toBe(true);
    expect(scheduleAllows({ type: 'dateWindow', hours: { start: 18, end: 21 } }, FRI_10_IST)).toBe(false);
  });

  it('finds the next start or end inside the horizon', () => {
    const startsAt = new Date(FRI_10_IST.getTime() + 2 * HOUR);
    const endsAt = new Date(FRI_10_IST.getTime() + 26 * HOUR);
    expect(nextChangeAt({ startsAt, endsAt }, FRI_10_IST)).toEqual(startsAt);
    expect(nextChangeAt({ startsAt, endsAt }, startsAt)).toEqual(endsAt);
    expect(nextChangeAt({ endsAt: new Date(FRI_10_IST.getTime() + 30 * 24 * HOUR) }, FRI_10_IST)).toBeUndefined();
    expect(closedReason({ startsAt, endsAt }, FRI_10_IST)).toBe('This offer has not started yet');
  });

  it('steps store hours for recurring windows', () => {
    // Footwear Friday ends at midnight IST.
    expect(nextChangeAt({ conditions: { type: 'dateWindow', daysOfWeek: [5] } }, FRI_10_IST)).toEqual(new Date('2026-10-30T18:30:00Z'));
    // An evening flash sale opens at 18:00 IST.
    expect(nextChangeAt({ conditions: { type: 'dateWindow', hours: { start: 18, end: 21 } } }, FRI_10_IST)).toEqual(
      new Date('2026-10-30T12:30:00Z'),
    );
    expect(nextChangeAt({ conditions: { type: 'minSubtotal', amount: 1 } }, FRI_10_IST)).toBeUndefined();
  });
});
