import type { Category, ProductInput, ProductListQuery } from '@storefront/contracts';
import { cacheNamespace } from '../../core/cache/cache';
import { config } from '../../core/config/env';
import type { EventBus } from '../../core/events/event-bus';
import { moduleLogger } from '../../core/logger';
import * as catalog from './catalog.service';
import type { ProductPage } from './catalog.service';
import type { ProductRecord } from './product.model';

/*
 * Catalog reads served cache-aside, for the storefront. Every write, and every domain event that
 * moves stock, bumps the cache generation so no page can show stale prices or availability for
 * longer than it takes the event to be delivered; the TTL is only a backstop.
 */

const log = moduleLogger('catalog.cache');

const cache = cacheNamespace('catalog', () => config().CATALOG_CACHE_TTL_SECONDS);

const stableKey = (value: Record<string, unknown>) =>
  Object.keys(value)
    .filter(k => value[k] !== undefined)
    .sort()
    .map(k => `${k}=${String(value[k])}`)
    .join('&');

export function list(query: ProductListQuery): Promise<ProductPage> {
  const key = `list:${stableKey(query as Record<string, unknown>)}`;
  log.debug({ key }, 'Cache: product list, from cache or loaded on a miss');
  return cache().getOrLoad(key, () => catalog.list(query));
}

export function categories(): Promise<Category[]> {
  log.debug('Cache: categories, from cache or loaded on a miss');
  return cache().getOrLoad('categories', () => catalog.categories());
}

export function findBySlug(slug: string): Promise<ProductRecord | null> {
  log.debug({ slug }, 'Cache: product page, from cache or loaded on a miss');
  return cache().getOrLoad(`slug:${slug}`, () => catalog.findBySlug(slug));
}

export async function create(input: ProductInput, actor: string): Promise<ProductRecord> {
  const product = await catalog.create(input, actor);
  await invalidate();
  return product;
}

export async function update(id: string, patch: Partial<ProductInput>, actor: string): Promise<ProductRecord> {
  const product = await catalog.update(id, patch, actor);
  await invalidate();
  return product;
}

export async function remove(id: string, actor: string): Promise<void> {
  await catalog.remove(id, actor);
  await invalidate();
}

/** Drops every cached catalog read at once by bumping the namespace generation. */
export function invalidate(): Promise<void> {
  log.debug('Cache: invalidating every cached catalog read');
  return cache().invalidate();
}

/** Product edits made elsewhere (imports, reviews) and stock moves (checkout, refunds) also invalidate. */
export function registerCatalogCacheHandlers(bus: EventBus): void {
  bus.subscribe('ProductChanged', 'catalog.cache-invalidate-product', () => invalidate());
  bus.subscribe('StockChanged', 'catalog.cache-invalidate-stock', () => invalidate());
}
