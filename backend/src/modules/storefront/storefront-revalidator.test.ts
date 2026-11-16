import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { domainEvent } from '../../core/events/domain-events';
import { EventBus } from '../../core/events/event-bus';
import type { DeadLetterStore } from '../../core/queue/dead-letter.store';
import { UnrecoverableJobError } from '../../core/queue/job-queue';
import { MemoryJobQueue } from '../../core/queue/memory-job-queue';
import type { ProductRecord } from '../catalog/product.model';
import type { LivePromotions } from '../pricing/promotion.cache';
import { StorefrontRevalidator } from './storefront-revalidator';

const logger = { debug: vi.fn(), warn: vi.fn() };
const products = {
  findById: vi.fn(async (id: string) => (id === 'p1' ? ({ slug: 'oxford-shirt' } as ProductRecord) : null)),
};
const NOW = new Date('2026-10-30T04:30:00Z').getTime();
const SECOND = 1_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const noDeadLetters = { record: async () => {} } as unknown as DeadLetterStore;

/** A promotion that starts and ends at the given times, as pricing reports it: changes are visible up to 8 days ahead. */
const scheduleOf = (startsAt?: number, endsAt?: number): LivePromotions => ({
  liveAt: async now => {
    const next = [startsAt, endsAt].find(d => d !== undefined && d > now.getTime() && d - now.getTime() <= 8 * DAY);
    return { promotions: [], nextChangeAt: next === undefined ? undefined : new Date(next) };
  },
});

/** A revalidator on a real in-memory queue whose clock the test moves by hand. */
function harness({ status = 200, promotions = scheduleOf() }: { status?: number; promotions?: LivePromotions } = {}) {
  let now = NOW;
  const posts: Array<{ at: number; tags: string[] }> = [];
  const http = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    posts.push({ at: now, tags: JSON.parse(init!.body as string).tags });
    return new Response('{}', { status });
  });
  const jobs = new MemoryJobQueue(noDeadLetters, pino({ level: 'silent' }), { clock: () => now });
  const r = new StorefrontRevalidator(
    { url: 'http://web/api/revalidate', secret: 'x'.repeat(16) },
    { products, jobs, promotions },
    logger,
    http as typeof fetch,
    () => new Date(now),
  );
  const bus = new EventBus();
  r.register({ bus, jobs });
  const promotionChanged = async () => {
    const event = domainEvent('PromotionChanged', 'promo1', { promotionId: 'promo1', version: 1, change: 'created', status: 'active' });
    for (const s of bus.handlersFor('PromotionChanged')) await s.run(event, { attempt: 1, maxAttempts: 8 });
  };
  const advanceTo = async (at: number) => {
    now = at;
    await jobs.drain();
  };
  return { r, http, jobs, posts, promotionChanged, advanceTo, now: () => now };
}

describe('StorefrontRevalidator', () => {
  it('maps product ids to listing, id, slug and offers tags', async () => {
    const { r } = harness();
    expect(await r.tagsFor(['p1', 'gone', 'p1'])).toEqual([
      'offers',
      'product-id:gone',
      'product-id:p1',
      'product:oxford-shirt',
      'products',
    ]);
    expect(await r.tagsFor([], ['offers'])).toEqual(['offers']);
  });

  it('posts the tags with the shared secret', async () => {
    const { r, http } = harness();
    await r.revalidate(['products']);
    const [url, init] = http.mock.calls[0];
    expect(url).toBe('http://web/api/revalidate');
    expect((init!.headers as Record<string, string>)['x-revalidate-secret']).toBe('x'.repeat(16));
    expect(JSON.parse(init!.body as string)).toEqual({ tags: ['products'] });
  });

  it('does not retry when the storefront rejects the secret', async () => {
    await expect(harness({ status: 401 }).r.revalidate(['products'])).rejects.toBeInstanceOf(UnrecoverableJobError);
    await expect(harness({ status: 503 }).r.revalidate(['products'])).rejects.not.toBeInstanceOf(UnrecoverableJobError);
  });

  it('revalidates the offers tag once for a burst of promotion changes', async () => {
    const { posts, promotionChanged, advanceTo } = harness();
    await promotionChanged();
    await promotionChanged();
    await advanceTo(NOW);
    expect(posts).toEqual([]);
    await advanceTo(NOW + 30 * SECOND);
    expect(posts.map(p => p.tags)).toEqual([['offers']]);
  });

  it('revalidates offers shortly after a scheduled promotion starts and again after it ends', async () => {
    const startsAt = NOW + 2 * HOUR;
    const endsAt = NOW + 50 * HOUR;
    const { posts, promotionChanged, advanceTo } = harness({ promotions: scheduleOf(startsAt, endsAt) });
    await promotionChanged();
    await promotionChanged();
    await advanceTo(NOW + 30 * SECOND);
    posts.length = 0;

    await advanceTo(startsAt - 1);
    expect(posts).toEqual([]);
    await advanceTo(startsAt + 5 * SECOND);
    expect(posts.map(p => p.tags)).toEqual([['offers']]);

    await advanceTo(endsAt - 1);
    expect(posts).toHaveLength(1);
    await advanceTo(endsAt + 5 * SECOND);
    expect(posts.map(p => p.tags)).toEqual([['offers'], ['offers']]);
  });

  it('notices a change beyond the look-ahead horizon by checking again, without piling up jobs', async () => {
    const endsAt = NOW + 40 * DAY;
    const { r, jobs, posts, advanceTo } = harness({ promotions: scheduleOf(undefined, endsAt) });
    await r.start();
    await advanceTo(NOW + HOUR);
    await r.start();
    const pending = async () => (await jobs.counts()).reduce((n, q) => n + q.waiting + q.delayed, 0);
    expect(await pending()).toBe(1);

    for (let at = NOW + DAY; at < endsAt; at += DAY) await advanceTo(at);
    expect(posts).toEqual([]);
    expect(await pending()).toBe(1);
    await advanceTo(endsAt + 5 * SECOND);
    expect(posts.map(p => p.tags)).toEqual([['offers']]);
  });
});
