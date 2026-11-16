import type { Category, ProductInput, ProductListQuery } from '@storefront/contracts';
import { CacheNamespace, type CacheObserver, type CacheProvider } from '../../core/cache/cache';
import type { EventBus } from '../../core/events/event-bus';
import type { CatalogService, ProductPage } from './catalog.service';
import type { ProductRecord } from './product.model';

/** What the HTTP layer needs from the catalog; implemented by the service and by its caching decorator. */
export type Catalog = Pick<CatalogService, 'list' | 'categories' | 'findBySlug' | 'create' | 'update' | 'delete'>;

const stableKey = (value: Record<string, unknown>) =>
  Object.keys(value)
    .filter(k => value[k] !== undefined)
    .sort()
    .map(k => `${k}=${String(value[k])}`)
    .join('&');

/**
 * Decorator that serves catalog reads cache-aside. Every write, and every domain event that moves
 * stock, bumps the namespace generation so no page can show stale prices or availability for
 * longer than it takes the event to be delivered; the TTL is only a backstop.
 */
export class CachingCatalog implements Catalog {
  private readonly namespace: CacheNamespace;

  constructor(
    private readonly inner: CatalogService,
    cache: CacheProvider,
    ttlSeconds: number,
    observer?: CacheObserver,
  ) {
    this.namespace = new CacheNamespace(cache, 'catalog', ttlSeconds, observer);
  }

  list(query: ProductListQuery): Promise<ProductPage> {
    return this.namespace.getOrLoad(`list:${stableKey(query as Record<string, unknown>)}`, () => this.inner.list(query));
  }

  categories(): Promise<Category[]> {
    return this.namespace.getOrLoad('categories', () => this.inner.categories());
  }

  findBySlug(slug: string): Promise<ProductRecord | null> {
    return this.namespace.getOrLoad(`slug:${slug}`, () => this.inner.findBySlug(slug));
  }

  async create(input: ProductInput, actor: string): Promise<ProductRecord> {
    const product = await this.inner.create(input, actor);
    await this.invalidate();
    return product;
  }

  async update(id: string, patch: Partial<ProductInput>, actor: string): Promise<ProductRecord> {
    const product = await this.inner.update(id, patch, actor);
    await this.invalidate();
    return product;
  }

  async delete(id: string, actor: string): Promise<void> {
    await this.inner.delete(id, actor);
    await this.invalidate();
  }

  invalidate(): Promise<void> {
    return this.namespace.invalidate();
  }

  registerInvalidation(bus: EventBus): void {
    const bump = async () => this.invalidate();
    bus.subscribe('ProductChanged', 'catalog.cache-invalidate-product', bump);
    bus.subscribe('StockChanged', 'catalog.cache-invalidate-stock', bump);
  }
}
