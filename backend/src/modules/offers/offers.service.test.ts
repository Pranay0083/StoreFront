import type { PriceBreakdown } from '@storefront/contracts';
import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { MemoryLruCache } from '../../core/cache/cache';
import { LocalPubSub } from '../../core/pubsub';
import { PromotionCache } from '../pricing/promotion.cache';
import { storedPromotion } from '../../../test/helpers/promotions';
import { OffersService } from './offers.service';

const HOUR = 3_600_000;
const T0 = new Date('2026-10-30T04:30:00Z');
const offer = (input: Record<string, unknown>) => storedPromotion({ action: { type: 'freeShipping' }, ...input });

function service(initial: ReturnType<typeof offer>[]) {
  const clock = { now: T0 };
  const source = { records: initial, findActive: async () => source.records };
  const pricing = { price: vi.fn(async () => ({}) as PriceBreakdown) };
  const promotions = new PromotionCache(source, new LocalPubSub(), pino({ level: 'silent' }));
  const offers = new OffersService(
    promotions,
    { findByIds: async () => [], findMatching: async () => [] },
    pricing,
    new MemoryLruCache(100, () => clock.now.getTime()),
    { warn: vi.fn() },
    undefined,
    () => clock.now,
  );
  return { offers, clock, source, promotions };
}

describe('OffersService', () => {
  it('serves the cached read model until it is invalidated', async () => {
    const { offers, source, promotions } = service([offer({ name: 'Ships free' })]);
    expect((await offers.live()).offers.map(o => o.name)).toEqual(['Ships free']);
    source.records = [offer({ name: 'Ships faster' })];
    promotions.invalidate();
    expect((await offers.live()).offers.map(o => o.name)).toEqual(['Ships free']);
    await offers.invalidate();
    expect((await offers.live()).offers.map(o => o.name)).toEqual(['Ships faster']);
  });

  it('drops an offer at its end and adds one at its start without any event', async () => {
    const { offers, clock } = service([
      offer({ name: 'Ends soon', endsAt: new Date(T0.getTime() + HOUR).toISOString() }),
      offer({ name: 'Starts later', startsAt: new Date(T0.getTime() + 2 * HOUR).toISOString() }),
    ]);
    const first = await offers.live();
    expect(first.offers.map(o => o.name)).toEqual(['Ends soon']);
    expect(first.nextChangeAt).toBe(new Date(T0.getTime() + HOUR).toISOString());

    clock.now = new Date(T0.getTime() + HOUR);
    expect((await offers.live()).offers).toEqual([]);
    clock.now = new Date(T0.getTime() + 2 * HOUR + 1);
    expect((await offers.live()).offers.map(o => o.name)).toEqual(['Starts later']);
  });
});
