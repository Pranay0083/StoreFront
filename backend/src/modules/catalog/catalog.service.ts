import type { Category, ProductInput, ProductListQuery, SearchFacets } from '@storefront/contracts';
import { ConflictError, NotFoundError } from '../../core/errors';
import { logger } from '../../core/logger';
import { domainEvent } from '../../core/events/domain-events';
import type { OutboxStore } from '../../core/events/outbox.store';
import type { Session, TransactionRunner } from '../../core/persistence/transaction';
import { slugify } from '../../core/text';
import type * as inventoryModule from '../inventory/inventory.service';
import type { ProductRecord } from './product.model';
import { encodeCursor } from './product-cursor';
import { ProductQueryBuilder } from './product-query.builder';
import type { ProductSearch } from './product-search';
import type * as productRepository from './product.repository';

// Transitional: this class still receives inventory (now a function module) through its constructor.
type InventoryService = typeof inventoryModule;
// Transitional: the product repository is a function module now; this class still receives it.
type ProductRepository = typeof productRepository;

export interface ProductPage {
  items: ProductRecord[];
  total: number;
  page: number;
  pages: number;
  nextCursor: string | null;
  /** Present on text searches. */
  facets?: SearchFacets;
}

export class CatalogService {
  constructor(
    private readonly products: ProductRepository,
    private readonly inventory: InventoryService,
    private readonly tx: TransactionRunner,
    private readonly outbox: OutboxStore,
    private readonly searchEngine: ProductSearch,
  ) {}

  private changed(productId: string, change: 'created' | 'updated' | 'deleted', session: Session) {
    return this.outbox.append([domainEvent('ProductChanged', productId, { productId, change })], session);
  }

  async list(query: ProductListQuery): Promise<ProductPage> {
    if (query.q) {
      const found = await this.searchEngine.search({ ...query, q: query.q });
      return { ...found, page: query.page, pages: Math.ceil(found.total / query.limit), nextCursor: null };
    }
    const builder = ProductQueryBuilder.fromListQuery(query);
    const spec = builder.build();
    const [items, total] = await Promise.all([this.products.find(spec), this.products.count(spec.countFilter)]);
    const last = items.at(-1);
    const nextCursor = last && items.length === query.limit ? encodeCursor(builder.sort, last) : null;
    return { items, total, page: query.page, pages: Math.ceil(total / query.limit), nextCursor };
  }

  categories(): Promise<Category[]> {
    return this.products.categoryCounts();
  }

  findBySlug(slug: string): Promise<ProductRecord | null> {
    return this.products.findBySlug(slug);
  }

  findById(id: string): Promise<ProductRecord | null> {
    return this.products.findById(id);
  }

  /** Folds a review's rating change into the product and announces it, inside the caller's transaction. */
  async applyRating(
    productId: string,
    delta: { sum: number; count: number },
    session: Session,
  ): Promise<{ rating: number; numReviews: number }> {
    const summary = await this.products.applyRatingDelta(productId, delta.sum, delta.count, session);
    await this.changed(productId, 'updated', session);
    return summary;
  }

  async create(input: ProductInput, actor: string): Promise<ProductRecord> {
    const slug = input.slug || slugify(input.title);
    if (await this.products.existsBySlug(slug)) throw new ConflictError('Slug already exists');
    const product = await this.tx.run(async session => {
      const created = await this.products.create({ ...input, slug }, session);
      await this.inventory.recordOpeningStock(String(created._id), created.sizes, actor, session);
      await this.changed(String(created._id), 'created', session);
      return created;
    });
    logger.info({ actor, productId: product._id, slug }, 'Product created');
    return product;
  }

  async update(id: string, patch: Partial<ProductInput>, actor: string): Promise<ProductRecord> {
    const product = await this.tx.run(async session => {
      if (patch.sizes) await this.inventory.setStockLevels(id, patch.sizes, actor, session);
      const updated = await this.products.update(id, patch, session);
      if (updated) await this.changed(id, 'updated', session);
      return updated;
    });
    if (!product) throw new NotFoundError('Product not found');
    logger.info({ actor, productId: id }, 'Product updated');
    return product;
  }

  async delete(id: string, actor: string): Promise<void> {
    const deleted = await this.tx.run(async session => {
      if (!(await this.products.deleteById(id, session))) return false;
      await this.changed(id, 'deleted', session);
      return true;
    });
    if (!deleted) throw new NotFoundError('Product not found');
    logger.info({ actor, productId: id }, 'Product deleted');
  }
}
