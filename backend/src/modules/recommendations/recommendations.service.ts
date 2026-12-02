import { MAX_RECOMMENDATIONS, type RecommendedProduct, type Recommendations, isInStock } from '@storefront/contracts';
import { cacheNamespace } from '../../core/cache/cache';
import { config } from '../../core/config/env';
import { NotFoundError } from '../../core/errors';
import type { BackgroundPart, Wiring } from '../../core/lifecycle';
import { moduleLogger } from '../../core/logger';
import { jobQueue } from '../../core/queue/job-queue';
import type { ProductRecord } from '../catalog/product.model';
import * as products from '../catalog/product.repository';
import * as orderQueries from '../orders/order-queries';
import { DEFAULT_THRESHOLDS, mineAssociations } from './association';
import * as recommendations from './recommendation.repository';

/*
 * "Frequently bought together": a scheduled job mines association rules from recent paid orders;
 * a product with no strong pairs falls back to its category's best sellers. Reads are cached and
 * the cache is dropped whenever products, stock or the rules change.
 */

const log = moduleLogger('recommendations');

export const REBUILD_RECOMMENDATIONS_JOB = 'recommendations.rebuild';
const CACHE_TTL_SECONDS = 600;
/** Larger than the biggest page plus the product itself. */
const BESTSELLER_POOL = 2 * MAX_RECOMMENDATIONS;
/** How many best sellers overall are considered when ranking a category. */
const BESTSELLER_SCAN = 200;

const cache = cacheNamespace('recommendations', CACHE_TTL_SECONDS);

interface RebuildStats {
  orders: number;
  products: number;
  rules: number;
  durationMs: number;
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

/** Defines the rebuild job and drops the cache when products or stock change (every process). */
function register({ jobs, bus }: Wiring): void {
  jobs.register({
    name: REBUILD_RECOMMENDATIONS_JOB,
    queue: 'maintenance',
    attempts: 2,
    handler: () => rebuild().then(() => undefined),
  });
  bus.subscribe('ProductChanged', 'recommendations.invalidate', async () => {
    log.debug('Cache: a product changed, dropping cached recommendations');
    await cache().invalidate();
  });
  bus.subscribe('StockChanged', 'recommendations.invalidate-stock', async () => {
    log.debug('Cache: stock moved, dropping cached recommendations');
    await cache().invalidate();
  });
}

/** Arms the periodic rebuild and queues one at boot (only where jobs are consumed). */
function start(): void {
  const everyMs = config().RECOMMENDATIONS_REBUILD_INTERVAL_MS;
  log.debug({ everyMs }, 'Schedule: arming the periodic rebuild and queueing one at boot');
  jobQueue()
    .schedule(REBUILD_RECOMMENDATIONS_JOB, {}, { everyMs })
    .catch(err => log.error({ err }, 'Could not schedule the recommendations rebuild'));
  enqueueRebuild('boot', 3_600_000).catch(err => log.error({ err }, 'Could not queue the initial recommendations rebuild'));
}

export const recommendationsBackground: BackgroundPart = { register, start };

/** Queues a rebuild; repeated requests within the same minute collapse into one job. */
export function requestRebuild(): Promise<void> {
  log.debug('Rebuild: queueing a manual rebuild');
  return enqueueRebuild('manual', 60_000);
}

function enqueueRebuild(trigger: 'boot' | 'manual', dedupeWindowMs: number): Promise<void> {
  const window = Math.floor(Date.now() / dedupeWindowMs);
  return jobQueue().enqueue(REBUILD_RECOMMENDATIONS_JOB, {}, { jobId: `recommendations-${trigger}-${window}` });
}

export async function rebuild(now = new Date()): Promise<RebuildStats> {
  const started = performance.now();
  const since = new Date(now.getTime() - config().RECOMMENDATIONS_LOOKBACK_DAYS * 86_400_000);
  log.debug({ since }, 'Rebuild: reading the baskets of paid orders since this date');
  const baskets: string[][] = [];
  for await (const basket of orderQueries.paidBaskets(since)) baskets.push(basket);

  log.debug({ baskets: baskets.length }, 'Rebuild: mining association rules');
  const rules = mineAssociations(baskets, DEFAULT_THRESHOLDS);
  await recommendations.replaceAll(rules, now);
  await cache().invalidate();

  const stats = {
    orders: baskets.length,
    products: rules.size,
    rules: [...rules.values()].reduce((s, r) => s + r.length, 0),
    durationMs: Math.round(performance.now() - started),
  };
  log.info(stats, 'Rebuilt frequently-bought-together recommendations');
  return stats;
}

export function forProduct(productId: string, limit: number): Promise<Recommendations> {
  log.debug({ productId, limit }, 'For product: from cache or loaded on a miss');
  return cache().getOrLoad(`${productId}:${limit}`, () => load(productId, limit));
}

async function load(productId: string, limit: number): Promise<Recommendations> {
  const product = await products.findById(productId);
  if (!product) throw new NotFoundError('Product not found');

  const associations = await recommendations.associationsFor(productId);
  if (associations.length) {
    const found = await products.findManyByIds(associations.map(a => a.productId));
    const byId = new Map(found.filter(isInStock).map(p => [String(p._id), p]));
    const items = associations.flatMap(a => {
      const p = byId.get(a.productId);
      return p ? [{ ...summary(p), score: { confidence: a.confidence, lift: a.lift, pairCount: a.pairCount } }] : [];
    });
    if (items.length) {
      log.debug({ productId, items: items.length }, 'For product: answering with frequently bought together');
      return { productId, source: 'frequently-bought-together', items: items.slice(0, limit) };
    }
  }
  log.debug({ productId, category: product.category }, 'For product: no in-stock pairs, falling back to category best sellers');
  return { productId, source: 'category-bestsellers', items: await categoryBestsellers(product, limit) };
}

async function categoryBestsellers(product: Pick<ProductRecord, '_id' | 'category'>, limit: number): Promise<RecommendedProduct[]> {
  const pool = await cache().getOrLoad(`bestsellers:${product.category}`, () => rankCategory(product.category));
  return pool.filter(p => p._id !== String(product._id)).slice(0, limit);
}

/**
 * A bounded, per-category ranking shared by every product in the category: best sellers first,
 * then top-rated. Only the candidates are loaded, never the whole category.
 */
async function rankCategory(category: string): Promise<RecommendedProduct[]> {
  log.debug({ category }, 'Category ranking: loading best sellers and top-rated candidates');
  const sold = await orderQueries.bestSellingProductIds(BESTSELLER_SCAN);
  const rank = new Map(sold.map((id, i) => [id, i]));
  const [bestSellers, topRated] = await Promise.all([products.findManyByIds(sold), products.topRatedInCategory(category, BESTSELLER_POOL)]);
  const candidates = new Map([...bestSellers.filter(p => p.category === category), ...topRated].map(p => [String(p._id), p]));
  return [...candidates.values()]
    .filter(isInStock)
    .sort((a, b) => (rank.get(String(a._id)) ?? Infinity) - (rank.get(String(b._id)) ?? Infinity) || b.rating - a.rating)
    .slice(0, BESTSELLER_POOL)
    .map(summary);
}
