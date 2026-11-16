import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeWithRedis, testRedis, uniquePrefix } from '../../../test/helpers/redis';
import { storedPromotion } from '../../../test/helpers/promotions';
import { waitFor } from '../../../test/helpers/wait';
import { LocalPubSub, RedisPubSub, type PubSub } from '../../core/pubsub';
import type { Redis } from '../../core/redis';
import { PromotionCache } from './promotion.cache';

const silent = pino({ level: 'silent' });
const HOUR = 3_600_000;
const T0 = new Date('2026-10-30T04:30:00Z');

const promo = (name: string, action: Record<string, unknown>, input: Record<string, unknown> = {}, redemptions = 0) =>
  storedPromotion({ name, action, ...input }, redemptions);

const shirt = { productId: 'p-shirt', slug: 'oxford-cotton-shirt', category: 'Men' };
const scarf = { productId: 'p-scarf', slug: 'silk-scarf', category: 'Accessories' };

function fakeSource(records: ReturnType<typeof promo>[]) {
  const source = { calls: 0, records, findActive: async () => (source.calls++, source.records) };
  return source;
}

const cacheOver = (source: ReturnType<typeof fakeSource>, pubsub: PubSub = new LocalPubSub(), ttlMs?: number, clock?: () => number) =>
  new PromotionCache(source, pubsub, silent, ttlMs, clock);

describe('PromotionCache', () => {
  it('indexes promotions by product, slug, category and code, keeping cart-wide ones global', async () => {
    const source = fakeSource([
      promo('Men any 3', { type: 'mixAndMatch', selector: { categories: ['Men'] }, quantity: 3, price: 1 }),
      promo(
        'Scarf combo',
        { type: 'fixedBundle', components: [{ selector: { slugs: ['silk-scarf'] }, qty: 1 }], price: 1 },
        { priority: 200 },
      ),
      promo('Pinned', { type: 'markdown', selector: { productIds: ['p-shirt'] }, percentOff: 5 }),
      promo('Sitewide', { type: 'percentOff', percent: 5 }, { priority: 50 }),
      promo('Coded', { type: 'markdown', selector: { productIds: ['p-none'] }, percentOff: 5 }, { activation: 'code', code: 'SAVE' }),
    ]);
    const index = await cacheOver(source).index();
    expect(index.candidatesFor([shirt]).map(p => p.name)).toEqual(['Men any 3', 'Pinned', 'Sitewide']);
    expect(index.candidatesFor([scarf]).map(p => p.name)).toEqual(['Scarf combo', 'Sitewide']);
    expect(index.candidatesFor([scarf], ['SAVE']).map(p => p.name)).toEqual(['Scarf combo', 'Coded', 'Sitewide']);
  });

  it('reads what is live now, in priority order, and when that next changes by the clock', async () => {
    const source = fakeSource([
      promo('Ends soon', { type: 'freeShipping' }, { endsAt: new Date(T0.getTime() + HOUR).toISOString() }),
      promo('Starts later', { type: 'freeShipping' }, { startsAt: new Date(T0.getTime() + 2 * HOUR).toISOString(), priority: 300 }),
      promo('Saturdays', { type: 'freeShipping' }, { conditions: { type: 'dateWindow', daysOfWeek: [6] } }),
      promo('Used up', { type: 'freeShipping' }, { usageLimit: 1 }, 1),
      promo('Always', { type: 'freeShipping' }, { priority: 200 }),
    ]);
    const live = await cacheOver(source).liveAt(T0);
    expect(live.promotions.map(p => p.name)).toEqual(['Always', 'Ends soon']);
    expect(live.promotions[0].summary).toBe('Free shipping');
    expect(live.nextChangeAt).toEqual(new Date(T0.getTime() + HOUR));
  });

  it('loads once for concurrent readers, serves from memory within the TTL and reloads after invalidation or expiry', async () => {
    let now = 0;
    const source = fakeSource([promo('Alpha', { type: 'freeShipping' })]);
    const cache = cacheOver(source, undefined, 1_000, () => now);
    const names = async () => (await cache.index()).promotions.map(p => p.name);
    await Promise.all([cache.index(), cache.index()]);
    expect(source.calls).toBe(1);

    source.records = [promo('Beta', { type: 'freeShipping' })];
    now = 500;
    expect(await names()).toEqual(['Alpha']);
    cache.invalidate();
    expect(await names()).toEqual(['Beta']);

    source.records = [];
    now = 900;
    expect(await names()).toEqual(['Beta']);
    now = 5_000;
    expect(await names()).toEqual([]);
  });

  it('invalidates peer instances through pub/sub, without echoing its own message', async () => {
    const shared = new LocalPubSub();
    await peers(shared, shared);
  });
});

/** Counts the invalidation broadcasts this instance has heard, including its own echoes. */
function listening(pubsub: PubSub) {
  let heard = 0;
  const wrapped: PubSub = {
    publish: (channel, message) => pubsub.publish(channel, message),
    subscribe: (channel, handler) =>
      pubsub.subscribe(channel, message => {
        handler(message);
        heard++;
      }),
    close: () => pubsub.close(),
  };
  return { pubsub: wrapped, heard: () => heard };
}

async function peers(pubsubA: PubSub, pubsubB: PubSub) {
  const sourceA = fakeSource([promo('Before', { type: 'freeShipping' })]);
  const sourceB = fakeSource([promo('Before', { type: 'freeShipping' })]);
  const echoes = listening(pubsubA);
  const a = cacheOver(sourceA, echoes.pubsub, 60_000);
  const b = cacheOver(sourceB, pubsubB, 60_000);
  await Promise.all([a.ready, b.ready]);
  const names = async (cache: PromotionCache) => (await cache.index()).promotions.map(p => p.name);
  expect([await names(a), await names(b)]).toEqual([['Before'], ['Before']]);

  sourceA.records = sourceB.records = [promo('After', { type: 'freeShipping' })];
  a.invalidate();
  expect(await names(a)).toEqual(['After']);
  await waitFor(async () => (await names(b))[0] === 'After', 5_000);

  // Its own broadcast arriving back must not drop the copy it just reloaded.
  sourceA.records = [promo('Later', { type: 'freeShipping' })];
  await waitFor(() => echoes.heard() >= 1, 5_000);
  expect(await names(a)).toEqual(['After']);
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
