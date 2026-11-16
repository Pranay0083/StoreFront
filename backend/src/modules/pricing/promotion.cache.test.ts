import { Types } from 'mongoose';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeWithRedis, testRedis, uniquePrefix } from '../../../test/helpers/redis';
import { waitFor } from '../../../test/helpers/wait';
import { LocalPubSub, RedisPubSub, type PubSub } from '../../core/pubsub';
import type { Redis } from '../../core/redis';
import { PromotionCache } from './promotion.cache';
import type { PromotionRecord } from './promotion.model';

const silent = pino({ level: 'silent' });
const HOUR = 3_600_000;
const T0 = new Date('2026-10-30T04:30:00Z');

const record = (name: string, action: PromotionRecord['action'], overrides: Partial<PromotionRecord> = {}): PromotionRecord =>
  ({
    _id: new Types.ObjectId(),
    name,
    description: '',
    status: 'active',
    activation: 'auto',
    priority: 100,
    exclusive: false,
    action,
    usedCount: 0,
    version: 1,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  }) as PromotionRecord;

const shirt = { productId: 'p-shirt', slug: 'oxford-cotton-shirt', category: 'Men' };
const scarf = { productId: 'p-scarf', slug: 'silk-scarf', category: 'Accessories' };

function fakeSource(records: PromotionRecord[]) {
  const source = { calls: 0, records, findActive: async () => (source.calls++, source.records) };
  return source;
}

const cacheOver = (source: ReturnType<typeof fakeSource>, pubsub: PubSub = new LocalPubSub(), ttlMs?: number, clock?: () => number) =>
  new PromotionCache(source, pubsub, silent, ttlMs, clock);

describe('PromotionCache', () => {
  it('indexes promotions by product, slug, category and code, keeping cart-wide ones global', async () => {
    const source = fakeSource([
      record('Men any 3', { type: 'mixAndMatch', selector: { categories: ['Men'] }, quantity: 3, price: 1 }),
      record(
        'Scarf combo',
        { type: 'fixedBundle', components: [{ selector: { slugs: ['silk-scarf'] }, qty: 1 }], price: 1 },
        { priority: 200 },
      ),
      record('Pinned', { type: 'markdown', selector: { productIds: ['p-shirt'] }, percentOff: 5 }),
      record('Sitewide', { type: 'percentOff', percent: 5 }, { priority: 50 }),
      record('Coded', { type: 'markdown', selector: { productIds: ['p-none'] }, percentOff: 5 }, { activation: 'code', code: 'SAVE' }),
    ]);
    const index = await cacheOver(source).index();
    expect(index.candidatesFor([shirt]).map(p => p.name)).toEqual(['Men any 3', 'Pinned', 'Sitewide']);
    expect(index.candidatesFor([scarf]).map(p => p.name)).toEqual(['Scarf combo', 'Sitewide']);
    expect(index.candidatesFor([scarf], ['SAVE']).map(p => p.name)).toEqual(['Scarf combo', 'Coded', 'Sitewide']);
  });

  it('reads what is live now, in priority order, and when that next changes by the clock', async () => {
    const source = fakeSource([
      record('Ends soon', { type: 'freeShipping' }, { endsAt: new Date(T0.getTime() + HOUR) }),
      record('Starts later', { type: 'freeShipping' }, { startsAt: new Date(T0.getTime() + 2 * HOUR), priority: 300 }),
      record('Saturdays', { type: 'freeShipping' }, { conditions: { type: 'dateWindow', daysOfWeek: [6] } }),
      record('Used up', { type: 'freeShipping' }, { usageLimit: 1, usedCount: 1 }),
      record('Always', { type: 'freeShipping' }, { priority: 200 }),
    ]);
    const live = await cacheOver(source).liveAt(T0);
    expect(live.promotions.map(p => p.name)).toEqual(['Always', 'Ends soon']);
    expect(live.promotions[0].summary).toBe('Free shipping');
    expect(live.nextChangeAt).toEqual(new Date(T0.getTime() + HOUR));
  });

  it('serves from memory within the TTL and reloads after invalidation or expiry', async () => {
    let now = 0;
    const source = fakeSource([record('A', { type: 'freeShipping' })]);
    const cache = cacheOver(source, undefined, 1_000, () => now);
    await Promise.all([cache.index(), cache.index()]);
    expect(source.calls).toBe(1);
    now = 500;
    await cache.index();
    expect(source.calls).toBe(1);
    cache.invalidate();
    source.records = [];
    expect((await cache.index()).promotions).toHaveLength(0);
    expect(source.calls).toBe(2);
    now = 5_000;
    await cache.index();
    expect(source.calls).toBe(3);
  });

  it('invalidates peer instances through pub/sub, without echoing its own message', async () => {
    const shared = new LocalPubSub();
    await peers(shared, shared);
  });
});

async function peers(pubsubA: PubSub, pubsubB: PubSub) {
  const sourceA = fakeSource([]);
  const sourceB = fakeSource([]);
  const a = cacheOver(sourceA, pubsubA, 60_000);
  const b = cacheOver(sourceB, pubsubB, 60_000);
  await Promise.all([a.ready, b.ready]);
  await Promise.all([a.index(), b.index()]);
  await Promise.all([a.index(), b.index()]);
  expect([sourceA.calls, sourceB.calls]).toEqual([1, 1]);

  a.invalidate();
  await waitFor(async () => {
    await b.index();
    return sourceB.calls === 2;
  }, 5_000);
  await a.index();
  // Its own broadcast arriving back must not drop the copy it just reloaded.
  await new Promise(resolve => setTimeout(resolve, 50));
  await a.index();
  expect(sourceA.calls).toBe(2);
}

describeWithRedis('PromotionCache over Redis', () => {
  let redis: Redis;
  let a: RedisPubSub;
  let b: RedisPubSub;
  beforeAll(() => {
    redis = testRedis();
    const prefix = `${uniquePrefix('promotions')}:`;
    a = new RedisPubSub(redis, silent, prefix);
    b = new RedisPubSub(redis, silent, prefix);
  });
  afterAll(async () => {
    await a.close();
    await b.close();
    await redis.quit();
  });

  it('reaches instances in other processes', async () => {
    await peers(a, b);
  });
});
