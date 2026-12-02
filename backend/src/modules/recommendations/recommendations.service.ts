import { MAX_RECOMMENDATIONS, type RecommendedProduct, type Recommendations, isInStock } from '@storefront/contracts';
import type { Logger } from 'pino';
import { CacheNamespace, type CacheObserver, type CacheProvider } from '../../core/cache/cache';
import { NotFoundError } from '../../core/errors';
import type { Wiring } from '../../core/lifecycle';
import type { JobQueue } from '../../core/queue/job-queue';
import type { ProductRecord } from '../catalog/product.model';
import type * as productRepository from '../catalog/product.repository';
import type * as orderQueries from '../orders/order-queries';
import { DEFAULT_THRESHOLDS, mineAssociations } from './association';
import type { RecommendationRepository } from './recommendation.model';

// Transitional: this module still receives the product repository (now a function module) as a dependency.
type ProductRepository = typeof productRepository;

// Transitional: this module still receives order queries (now a function module) as a dependency.
type OrderQueries = typeof orderQueries;

export const REBUILD_RECOMMENDATIONS_JOB = 'recommendations.rebuild';
const CACHE_TTL_SECONDS = 600;
/** Larger than the biggest page plus the product itself. */
const BESTSELLER_POOL = 2 * MAX_RECOMMENDATIONS;
/** How many best sellers overall are considered when ranking a category. */
const BESTSELLER_SCAN = 200;

interface RebuildStats {
  orders: number;
  products: number;
  rules: number;
  durationMs: number;
}

interface RecommendationSources {
  products: Pick<ProductRepository, 'findById' | 'findManyByIds' | 'topRatedInCategory'>;
  orders: Pick<OrderQueries, 'paidBaskets' | 'bestSellingProductIds'>;
  recommendations: RecommendationRepository;
}

const summary = (p: ProductRecord): RecommendedProduct => ({
  _id: String(p._id),
  title: p.title,
  slug: p.slug,
  price: p.price,
  compareAtPrice: p.compareAtPrice ?? null,
  images: p.images,
  category: p.category,
  rating: p.rating,
  numReviews: p.numReviews,
});

export class RecommendationsService {
  private readonly cache: CacheNamespace;

  constructor(
    private readonly sources: RecommendationSources,
    cache: CacheProvider,
    private readonly jobs: JobQueue,
    private readonly logger: Logger,
    private readonly options: { rebuildIntervalMs: number; lookbackDays: number },
    observer?: CacheObserver,
  ) {
    this.cache = new CacheNamespace(cache, 'recommendations', CACHE_TTL_SECONDS, observer);
  }

  register({ jobs, bus }: Wiring): void {
    jobs.register({
      name: REBUILD_RECOMMENDATIONS_JOB,
      queue: 'maintenance',
      attempts: 2,
      handler: () => this.rebuild().then(() => undefined),
    });
    bus.subscribe('ProductChanged', 'recommendations.invalidate', async () => this.cache.invalidate());
    bus.subscribe('StockChanged', 'recommendations.invalidate-stock', async () => this.cache.invalidate());
  }

  start(): void {
    this.jobs
      .schedule(REBUILD_RECOMMENDATIONS_JOB, {}, { everyMs: this.options.rebuildIntervalMs })
      .catch(err => this.logger.error({ err }, 'Could not schedule the recommendations rebuild'));
    this.enqueueRebuild('boot', 3_600_000).catch(err => this.logger.error({ err }, 'Could not queue the initial recommendations rebuild'));
  }

  /** Queues a rebuild; repeated requests within the same minute collapse into one job. */
  requestRebuild(): Promise<void> {
    return this.enqueueRebuild('manual', 60_000);
  }

  private enqueueRebuild(trigger: 'boot' | 'manual', dedupeWindowMs: number): Promise<void> {
    const window = Math.floor(Date.now() / dedupeWindowMs);
    return this.jobs.enqueue(REBUILD_RECOMMENDATIONS_JOB, {}, { jobId: `recommendations-${trigger}-${window}` });
  }

  async rebuild(now = new Date()): Promise<RebuildStats> {
    const started = performance.now();
    const since = new Date(now.getTime() - this.options.lookbackDays * 86_400_000);
    const baskets: string[][] = [];
    for await (const basket of this.sources.orders.paidBaskets(since)) baskets.push(basket);

    const rules = mineAssociations(baskets, DEFAULT_THRESHOLDS);
    await this.sources.recommendations.replaceAll(rules, now);
    await this.cache.invalidate();

    const stats = {
      orders: baskets.length,
      products: rules.size,
      rules: [...rules.values()].reduce((s, r) => s + r.length, 0),
      durationMs: Math.round(performance.now() - started),
    };
    this.logger.info(stats, 'Rebuilt frequently-bought-together recommendations');
    return stats;
  }

  forProduct(productId: string, limit: number): Promise<Recommendations> {
    return this.cache.getOrLoad(`${productId}:${limit}`, () => this.load(productId, limit));
  }

  private async load(productId: string, limit: number): Promise<Recommendations> {
    const product = await this.sources.products.findById(productId);
    if (!product) throw new NotFoundError('Product not found');

    const associations = await this.sources.recommendations.associationsFor(productId);
    if (associations.length) {
      const products = await this.sources.products.findManyByIds(associations.map(a => a.productId));
      const byId = new Map(products.filter(isInStock).map(p => [String(p._id), p]));
      const items = associations.flatMap(a => {
        const p = byId.get(a.productId);
        return p ? [{ ...summary(p), score: { confidence: a.confidence, lift: a.lift, pairCount: a.pairCount } }] : [];
      });
      if (items.length) return { productId, source: 'frequently-bought-together', items: items.slice(0, limit) };
    }
    return { productId, source: 'category-bestsellers', items: await this.categoryBestsellers(product, limit) };
  }

  private async categoryBestsellers(product: Pick<ProductRecord, '_id' | 'category'>, limit: number): Promise<RecommendedProduct[]> {
    const pool = await this.cache.getOrLoad(`bestsellers:${product.category}`, () => this.rankCategory(product.category));
    return pool.filter(p => p._id !== String(product._id)).slice(0, limit);
  }

  /**
   * A bounded, per-category ranking shared by every product in the category: best sellers first,
   * then top-rated. Only the candidates are loaded, never the whole category.
   */
  private async rankCategory(category: string): Promise<RecommendedProduct[]> {
    const sold = await this.sources.orders.bestSellingProductIds(BESTSELLER_SCAN);
    const rank = new Map(sold.map((id, i) => [id, i]));
    const [bestSellers, topRated] = await Promise.all([
      this.sources.products.findManyByIds(sold),
      this.sources.products.topRatedInCategory(category, BESTSELLER_POOL),
    ]);
    const candidates = new Map([...bestSellers.filter(p => p.category === category), ...topRated].map(p => [String(p._id), p]));
    return [...candidates.values()]
      .filter(isInStock)
      .sort((a, b) => (rank.get(String(a._id)) ?? Infinity) - (rank.get(String(b._id)) ?? Infinity) || b.rating - a.rating)
      .slice(0, BESTSELLER_POOL)
      .map(summary);
  }
}
