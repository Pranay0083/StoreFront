import { MAX_REVALIDATE_TAGS, REVALIDATE_SECRET_HEADER, STOREFRONT_TAGS } from '@storefront/contracts';
import type { Wiring } from '../../core/lifecycle';
import type { logger as appLogger } from '../../core/logger';
import { UnrecoverableJobError, type JobQueue } from '../../core/queue/job-queue';
import type * as productRepository from '../catalog/product.repository';
import { SCHEDULE_HORIZON_MS } from '../pricing/domain/schedule';
import type { LivePromotions } from '../pricing/promotion.cache';

// Transitional: this class still receives the product repository (now a function module) as a dependency.
type ProductRepository = typeof productRepository;

const REVALIDATE_STOREFRONT_JOB = 'storefront.revalidate';
const OFFER_BOUNDARY_JOB = 'storefront.offer-boundary';
/** Coalesces bursts (e.g. a run of checkouts on one product) into a single revalidation. */
const COALESCE_MS = 5_000;
/** Fire a moment after the boundary so the API's clock has certainly passed it when the page refetches. */
const BOUNDARY_GRACE_MS = 1_000;

interface StorefrontRevalidatorConfig {
  url: string;
  secret: string;
}

interface RevalidateJob {
  productIds?: string[];
  tags?: string[];
}

interface OfferBoundaryJob {
  /** False for a horizon checkpoint that only looks for the next change again. */
  revalidate: boolean;
}

type Logger = Pick<typeof appLogger, 'debug' | 'warn'>;

interface StorefrontRevalidatorDeps {
  products: Pick<ProductRepository, 'findById'>;
  jobs: JobQueue;
  promotions: LivePromotions;
}

/** Tells the Next.js storefront which cached pages are stale; best-effort, pages also expire on their own. */
export class StorefrontRevalidator {
  constructor(
    private readonly config: StorefrontRevalidatorConfig,
    private readonly deps: StorefrontRevalidatorDeps,
    private readonly logger: Logger,
    private readonly http: typeof fetch = fetch,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Product ids become listing, id and slug tags; any product change also refreshes offers, whose pieces it may be. */
  async tagsFor(productIds: readonly string[], extra: readonly string[] = []): Promise<string[]> {
    const tags = new Set(extra);
    if (productIds.length) tags.add(STOREFRONT_TAGS.products).add(STOREFRONT_TAGS.offers);
    for (const id of new Set(productIds)) {
      tags.add(STOREFRONT_TAGS.productId(id));
      const product = await this.deps.products.findById(id);
      if (product) tags.add(STOREFRONT_TAGS.product(product.slug));
    }
    return [...tags].sort();
  }

  async revalidate(tags: string[]): Promise<void> {
    for (let i = 0; i < tags.length; i += MAX_REVALIDATE_TAGS) await this.post(tags.slice(i, i + MAX_REVALIDATE_TAGS));
  }

  private async post(tags: string[]): Promise<void> {
    const res = await this.http(this.config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [REVALIDATE_SECRET_HEADER]: this.config.secret },
      body: JSON.stringify({ tags }),
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) return;
    if (res.status >= 400 && res.status < 500) throw new UnrecoverableJobError(`Storefront rejected revalidation with ${res.status}`);
    throw new Error(`Storefront revalidation failed with ${res.status}`);
  }

  register({ bus }: Wiring): void {
    this.deps.jobs.register<RevalidateJob>({
      name: REVALIDATE_STOREFRONT_JOB,
      queue: 'maintenance',
      attempts: 3,
      backoffMs: 5_000,
      handler: async ({ productIds = [], tags: extra = [] }) => {
        const tags = await this.tagsFor(productIds, extra);
        if (!tags.length) return;
        await this.revalidate(tags);
        this.logger.debug({ tags }, 'Storefront cache revalidated');
      },
    });
    this.deps.jobs.register<OfferBoundaryJob>({
      name: OFFER_BOUNDARY_JOB,
      queue: 'maintenance',
      attempts: 3,
      backoffMs: 5_000,
      handler: async ({ revalidate }) => {
        if (revalidate) {
          await this.revalidate([STOREFRONT_TAGS.offers]);
          this.logger.debug('An offer started or stopped on schedule; storefront revalidated');
        }
        await this.scheduleNextChange();
      },
    });

    bus.subscribe('ProductChanged', 'storefront.revalidate-product', e => this.enqueue({ productIds: [e.payload.productId] }));
    bus.subscribe('StockChanged', 'storefront.revalidate-stock', e => this.enqueue({ productIds: e.payload.productIds }));
    bus.subscribe('PromotionChanged', 'storefront.revalidate-offers', () => this.enqueue({ tags: [STOREFRONT_TAGS.offers] }));
    bus.subscribe('PromotionChanged', 'storefront.schedule-offer-boundaries', () => this.scheduleNextChange());
  }

  /** Re-arms the next offer boundary, e.g. after an in-memory queue lost its delayed jobs on restart. */
  async start(): Promise<void> {
    await this.scheduleNextChange().catch(err => this.logger.warn({ err }, 'Could not schedule offer boundaries'));
  }

  enqueue({ productIds = [], tags = [] }: RevalidateJob): Promise<void> {
    if (!productIds.length && !tags.length) return Promise.resolve();
    const ids = [...new Set(productIds)].sort();
    const extra = [...new Set(tags)].sort();
    return this.deps.jobs.enqueue(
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
  async scheduleNextChange(): Promise<void> {
    const now = this.clock();
    const { nextChangeAt } = await this.deps.promotions.liveAt(now);
    const runAt = nextChangeAt ?? new Date((Math.floor(now.getTime() / SCHEDULE_HORIZON_MS) + 1) * SCHEDULE_HORIZON_MS);
    await this.deps.jobs.enqueue<OfferBoundaryJob>(
      OFFER_BOUNDARY_JOB,
      { revalidate: Boolean(nextChangeAt) },
      { delayMs: runAt.getTime() - now.getTime() + BOUNDARY_GRACE_MS, jobId: `offer-boundary:${runAt.getTime()}` },
    );
  }
}
