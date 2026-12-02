import { MAX_REVALIDATE_TAGS, REVALIDATE_SECRET_HEADER, STOREFRONT_TAGS } from '@storefront/contracts';
import { config } from '../../core/config/env';
import type { BackgroundPart, Wiring } from '../../core/lifecycle';
import { moduleLogger } from '../../core/logger';
import { jobQueue, UnrecoverableJobError, type JobQueue } from '../../core/queue/job-queue';
import * as products from '../catalog/product.repository';
import { SCHEDULE_HORIZON_MS } from '../pricing/domain/schedule';
import { promotionCache, type LivePromotions } from '../pricing/promotion.cache';

/*
 * Tells the Next.js storefront which cached pages are stale; best-effort, pages also expire on their
 * own. Only built when STOREFRONT_REVALIDATE_SECRET is set (see the container).
 */

const log = moduleLogger('storefront');

const REVALIDATE_STOREFRONT_JOB = 'storefront.revalidate';
const OFFER_BOUNDARY_JOB = 'storefront.offer-boundary';
/** Coalesces bursts (e.g. a run of checkouts on one product) into a single revalidation. */
const COALESCE_MS = 5_000;
/** Fire a moment after the boundary so the API's clock has certainly passed it when the page refetches. */
const BOUNDARY_GRACE_MS = 1_000;

interface RevalidateJob {
  productIds?: string[];
  tags?: string[];
}

interface OfferBoundaryJob {
  /** False for a horizon checkpoint that only looks for the next change again. */
  revalidate: boolean;
}

/** What the revalidator talks to. Production takes them from the startup holders; tests pass fakes. */
export interface RevalidatorDeps {
  /** The storefront's revalidation endpoint and its shared secret. */
  url: string;
  secret: string;
  jobs: JobQueue;
  findProduct: (id: string) => Promise<{ slug: string } | null>;
  promotions: LivePromotions;
  http: typeof fetch;
  clock: () => Date;
}

function configuredDeps(): RevalidatorDeps {
  const env = config();
  if (!env.STOREFRONT_REVALIDATE_SECRET) throw new Error('STOREFRONT_REVALIDATE_SECRET is not set');
  return {
    url: env.STOREFRONT_REVALIDATE_URL ?? `${env.FRONTEND_URL}/api/revalidate`,
    secret: env.STOREFRONT_REVALIDATE_SECRET,
    jobs: jobQueue(),
    findProduct: products.findById,
    promotions: promotionCache(),
    http: fetch,
    clock: () => new Date(),
  };
}

/**
 * The revalidator's functions, closed over what they talk to. A factory (not module-level functions)
 * because it exists only when configured, and its tests drive it with a fake fetch, clock and queue.
 */
export function storefrontRevalidator(deps: RevalidatorDeps = configuredDeps()) {
  const { url, secret, jobs, findProduct, promotions, http, clock } = deps;

  /** Product ids become listing, id and slug tags; any product change also refreshes offers, whose pieces it may be. */
  async function tagsFor(productIds: readonly string[], extra: readonly string[] = []): Promise<string[]> {
    const tags = new Set(extra);
    if (productIds.length) tags.add(STOREFRONT_TAGS.products).add(STOREFRONT_TAGS.offers);
    for (const id of new Set(productIds)) {
      tags.add(STOREFRONT_TAGS.productId(id));
      const product = await findProduct(id);
      if (product) tags.add(STOREFRONT_TAGS.product(product.slug));
    }
    return [...tags].sort();
  }

  async function revalidate(tags: string[]): Promise<void> {
    for (let i = 0; i < tags.length; i += MAX_REVALIDATE_TAGS) await post(tags.slice(i, i + MAX_REVALIDATE_TAGS));
  }

  async function post(tags: string[]): Promise<void> {
    log.debug({ tags }, 'Revalidate: telling the storefront these cache tags are stale');
    const res = await http(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [REVALIDATE_SECRET_HEADER]: secret },
      body: JSON.stringify({ tags }),
      signal: AbortSignal.timeout(5_000),
    });
    log.debug({ status: res.status }, 'Revalidate: the storefront answered');
    if (res.ok) return;
    if (res.status >= 400 && res.status < 500) throw new UnrecoverableJobError(`Storefront rejected revalidation with ${res.status}`);
    throw new Error(`Storefront revalidation failed with ${res.status}`);
  }

  function register({ bus }: Wiring): void {
    jobs.register<RevalidateJob>({
      name: REVALIDATE_STOREFRONT_JOB,
      queue: 'maintenance',
      attempts: 3,
      backoffMs: 5_000,
      handler: async ({ productIds = [], tags: extra = [] }) => {
        const tags = await tagsFor(productIds, extra);
        if (!tags.length) return;
        await revalidate(tags);
        log.debug({ tags }, 'Storefront cache revalidated');
      },
    });
    jobs.register<OfferBoundaryJob>({
      name: OFFER_BOUNDARY_JOB,
      queue: 'maintenance',
      attempts: 3,
      backoffMs: 5_000,
      handler: async ({ revalidate: changed }) => {
        if (changed) {
          await revalidate([STOREFRONT_TAGS.offers]);
          log.debug('An offer started or stopped on schedule; storefront revalidated');
        }
        await scheduleNextChange();
      },
    });

    bus.subscribe('ProductChanged', 'storefront.revalidate-product', e => enqueue({ productIds: [e.payload.productId] }));
    bus.subscribe('StockChanged', 'storefront.revalidate-stock', e => enqueue({ productIds: e.payload.productIds }));
    bus.subscribe('PromotionChanged', 'storefront.revalidate-offers', () => enqueue({ tags: [STOREFRONT_TAGS.offers] }));
    bus.subscribe('PromotionChanged', 'storefront.schedule-offer-boundaries', () => scheduleNextChange());
  }

  /** Re-arms the next offer boundary, e.g. after an in-memory queue lost its delayed jobs on restart. */
  async function start(): Promise<void> {
    await scheduleNextChange().catch(err => log.warn({ err }, 'Could not schedule offer boundaries'));
  }

  function enqueue({ productIds = [], tags = [] }: RevalidateJob): Promise<void> {
    if (!productIds.length && !tags.length) return Promise.resolve();
    const ids = [...new Set(productIds)].sort();
    const extra = [...new Set(tags)].sort();
    log.debug({ productIds: ids, tags: extra }, 'Revalidate: queueing a coalesced revalidation');
    return jobs.enqueue(
      REVALIDATE_STOREFRONT_JOB,
      { productIds: ids, tags: extra },
      { delayMs: COALESCE_MS, jobId: `revalidate:${ids.join(',')}|${extra.join(',')}` },
    );
  }

  /**
   * Time passing fires no event, so the next moment any offer starts or stops (its dates, or a
   * recurring day/hour window) is a delayed job that revalidates the offers tag and then arms the
   * one after. With nothing inside the horizon, a checkpoint on a fixed grid looks again within it.
   * A job armed before a promotion changed may still fire; it only revalidates once more and re-arms,
   * and job ids are the run time, so every chain lands on the same next job.
   */
  async function scheduleNextChange(): Promise<void> {
    const now = clock();
    const { nextChangeAt } = await promotions.liveAt(now);
    const runAt = nextChangeAt ?? new Date((Math.floor(now.getTime() / SCHEDULE_HORIZON_MS) + 1) * SCHEDULE_HORIZON_MS);
    log.debug({ runAt, offerChange: Boolean(nextChangeAt) }, 'Schedule: arming the next offer boundary check');
    await jobs.enqueue<OfferBoundaryJob>(
      OFFER_BOUNDARY_JOB,
      { revalidate: Boolean(nextChangeAt) },
      { delayMs: runAt.getTime() - now.getTime() + BOUNDARY_GRACE_MS, jobId: `offer-boundary:${runAt.getTime()}` },
    );
  }

  const background: BackgroundPart = { register, start };
  return { background, register, start, tagsFor, revalidate, enqueue, scheduleNextChange };
}

export type StorefrontRevalidator = ReturnType<typeof storefrontRevalidator>;
