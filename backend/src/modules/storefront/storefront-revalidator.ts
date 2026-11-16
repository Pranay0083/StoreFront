import { MAX_REVALIDATE_TAGS, REVALIDATE_SECRET_HEADER, STOREFRONT_TAGS } from '@storefront/contracts';
import type { Wiring } from '../../core/lifecycle';
import type { logger as appLogger } from '../../core/logger';
import { UnrecoverableJobError, type JobQueue } from '../../core/queue/job-queue';
import type { ProductRepository } from '../catalog/product.repository';
import { nextBoundary, SCHEDULE_HORIZON_MS, type Scheduled } from '../offers/offer-schedule';

export const REVALIDATE_STOREFRONT_JOB = 'storefront.revalidate';
export const OFFER_BOUNDARY_JOB = 'storefront.offer-boundary';
/** Coalesces bursts (e.g. a run of checkouts on one product) into a single revalidation. */
const COALESCE_MS = 5_000;
/** Fire a moment after the boundary so the API's clock has certainly passed it when the page refetches. */
const BOUNDARY_GRACE_MS = 1_000;

export interface StorefrontRevalidatorConfig {
  url: string;
  secret: string;
}

export interface RevalidateJob {
  productIds?: string[];
  tags?: string[];
}

export interface OfferBoundaryJob {
  promotionId: string;
  version: number;
  /** False for a horizon checkpoint that only looks for the next boundary again. */
  revalidate: boolean;
}

type ScheduledPromotion = Scheduled & { _id: unknown; version: number };

export interface PromotionSchedule {
  findById(id: string): Promise<ScheduledPromotion | null>;
  findActive(): Promise<ScheduledPromotion[]>;
}

type Logger = Pick<typeof appLogger, 'debug' | 'warn'>;

/** Tells the Next.js storefront which cached pages are stale; best-effort, pages also expire on their own. */
export class StorefrontRevalidator {
  constructor(
    private readonly config: StorefrontRevalidatorConfig,
    private readonly products: Pick<ProductRepository, 'findById'>,
    private readonly promotions: PromotionSchedule,
    private readonly jobs: Pick<JobQueue, 'enqueue'>,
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
      const product = await this.products.findById(id);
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

  register({ bus, jobs }: Wiring): void {
    jobs.register<RevalidateJob>({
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
    jobs.register<OfferBoundaryJob>({
      name: OFFER_BOUNDARY_JOB,
      queue: 'maintenance',
      attempts: 3,
      backoffMs: 5_000,
      handler: async ({ promotionId, version, revalidate }) => {
        const promotion = await this.promotions.findById(promotionId);
        // A newer version scheduled its own boundaries; this one is stale.
        if (!promotion || promotion.version !== version) return;
        if (revalidate) {
          await this.revalidate([STOREFRONT_TAGS.offers]);
          this.logger.debug({ promotionId, version }, 'Offer started or stopped on schedule; storefront revalidated');
        }
        await this.schedule(promotion);
      },
    });

    bus.subscribe('ProductChanged', 'storefront.revalidate-product', e => this.enqueue({ productIds: [e.payload.productId] }));
    bus.subscribe('StockChanged', 'storefront.revalidate-stock', e => this.enqueue({ productIds: e.payload.productIds }));
    bus.subscribe('PromotionChanged', 'storefront.revalidate-offers', () => this.enqueue({ tags: [STOREFRONT_TAGS.offers] }));
    bus.subscribe('PromotionChanged', 'storefront.schedule-offer-boundaries', async e => {
      const promotion = await this.promotions.findById(e.payload.promotionId);
      if (promotion && promotion.version === e.payload.version) await this.schedule(promotion);
    });
  }

  /** Re-arms every active promotion's next boundary, e.g. after an in-memory queue lost its delayed jobs on restart. */
  async start(): Promise<void> {
    const active = await this.promotions.findActive().catch(err => {
      this.logger.warn({ err }, 'Could not schedule offer boundaries');
      return [];
    });
    for (const promotion of active) {
      await this.schedule(promotion).catch(err =>
        this.logger.warn({ err, promotionId: String(promotion._id) }, 'Could not schedule offer boundary'),
      );
    }
  }

  enqueue({ productIds = [], tags = [] }: RevalidateJob): Promise<void> {
    if (!productIds.length && !tags.length) return Promise.resolve();
    const ids = [...new Set(productIds)].sort();
    const extra = [...new Set(tags)].sort();
    return this.jobs.enqueue(
      REVALIDATE_STOREFRONT_JOB,
      { productIds: ids, tags: extra },
      { delayMs: COALESCE_MS, jobId: `revalidate:${ids.join(',')}|${extra.join(',')}` },
    );
  }

  /**
   * Time passing fires no event, so a promotion's next start or stop (its window, or a recurring
   * day/hour window) is a delayed job that revalidates the offers tag and then arms the one after.
   * Boundaries beyond the horizon get a checkpoint that looks again, keeping every delay short.
   */
  async schedule(promotion: ScheduledPromotion): Promise<void> {
    const now = this.clock();
    const promotionId = String(promotion._id);
    const at = nextBoundary(promotion, now);
    const later = [promotion.startsAt, promotion.endsAt].some(d => d && d.getTime() > now.getTime() + SCHEDULE_HORIZON_MS);
    const runAt = at ?? (later ? new Date(now.getTime() + SCHEDULE_HORIZON_MS) : undefined);
    if (!runAt) return;
    await this.jobs.enqueue<OfferBoundaryJob>(
      OFFER_BOUNDARY_JOB,
      { promotionId, version: promotion.version, revalidate: Boolean(at) },
      {
        delayMs: runAt.getTime() - now.getTime() + BOUNDARY_GRACE_MS,
        jobId: `offer-boundary:${promotionId}:${promotion.version}:${runAt.getTime()}`,
      },
    );
  }
}
