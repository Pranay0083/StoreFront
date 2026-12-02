import type { Category, ProductInput, ProductListQuery, SearchFacets } from '@storefront/contracts';
import { ConflictError, NotFoundError } from '../../core/errors';
import { domainEvent } from '../../core/events/domain-events';
import { outbox } from '../../core/events/outbox.store';
import { moduleLogger } from '../../core/logger';
import { inTransaction, type Session } from '../../core/persistence/transaction';
import { slugify } from '../../core/text';
import * as inventory from '../inventory/inventory.service';
import { searchEngine } from '../search/search.engine';
import type { ProductRecord } from './product.model';
import { encodeCursor } from './product-cursor';
import { ProductQueryBuilder } from './product-query.builder';
import * as products from './product.repository';

/*
 * The product catalog: browsing, search, and the admin's product edits. Reads here are uncached;
 * the storefront reads through `cached-catalog.ts`.
 */

const log = moduleLogger('catalog');

export interface ProductPage {
  items: ProductRecord[];
  total: number;
  page: number;
  pages: number;
  nextCursor: string | null;
  /** Present on text searches. */
  facets?: SearchFacets;
}

/** Tells caches, search and the storefront that the product changed, in the same transaction as the change. */
function changed(productId: string, change: 'created' | 'updated' | 'deleted', session: Session) {
  log.debug({ productId, change }, 'Outbox: queueing ProductChanged');
  return outbox().append([domainEvent('ProductChanged', productId, { productId, change })], session);
}

export async function list(query: ProductListQuery): Promise<ProductPage> {
  if (query.q) {
    log.debug({ q: query.q, page: query.page }, 'List: text query, asking the search engine');
    const found = await searchEngine().search({ ...query, q: query.q });
    return { ...found, page: query.page, pages: Math.ceil(found.total / query.limit), nextCursor: null };
  }
  log.debug({ category: query.category ?? null, sort: query.sort, page: query.page, cursor: !!query.cursor }, 'List: browsing the catalog');
  const builder = ProductQueryBuilder.fromListQuery(query);
  const spec = builder.build();
  const [items, total] = await Promise.all([products.find(spec), products.count(spec.countFilter)]);
  const last = items.at(-1);
  const nextCursor = last && items.length === query.limit ? encodeCursor(builder.sort, last) : null;
  log.debug({ returned: items.length, total, hasNextPage: !!nextCursor }, 'List: done');
  return { items, total, page: query.page, pages: Math.ceil(total / query.limit), nextCursor };
}

export function categories(): Promise<Category[]> {
  return products.categoryCounts();
}

export function findBySlug(slug: string): Promise<ProductRecord | null> {
  return products.findBySlug(slug);
}

export function findById(id: string): Promise<ProductRecord | null> {
  return products.findById(id);
}

/** Folds a review's rating change into the product and announces it, inside the caller's transaction. */
export async function applyRating(
  productId: string,
  delta: { sum: number; count: number },
  session: Session,
): Promise<{ rating: number; numReviews: number }> {
  log.debug({ productId, ...delta }, 'Rating: folding a review into the product rating');
  const summary = await products.applyRatingDelta(productId, delta.sum, delta.count, session);
  await changed(productId, 'updated', session);
  return summary;
}

export async function create(input: ProductInput, actor: string): Promise<ProductRecord> {
  const slug = input.slug || slugify(input.title);
  log.debug({ slug, actor }, 'Create: got a new product');
  if (await products.existsBySlug(slug)) {
    log.debug({ slug }, 'Create: rejected, the slug is taken');
    throw new ConflictError('Slug already exists');
  }
  const product = await inTransaction(async session => {
    const created = await products.create({ ...input, slug }, session);
    log.debug({ productId: String(created._id) }, 'Create: recording the opening stock in the ledger');
    await inventory.recordOpeningStock(String(created._id), created.sizes, actor, session);
    await changed(String(created._id), 'created', session);
    return created;
  });
  log.info({ actor, productId: product._id, slug }, 'Product created');
  return product;
}

export async function update(id: string, patch: Partial<ProductInput>, actor: string): Promise<ProductRecord> {
  log.debug({ productId: id, fields: Object.keys(patch), actor }, 'Update: got a product edit');
  const product = await inTransaction(async session => {
    if (patch.sizes) {
      log.debug({ productId: id }, 'Update: sizes changed, applying the stock levels through the ledger');
      await inventory.setStockLevels(id, patch.sizes, actor, session);
    }
    const updated = await products.update(id, patch, session);
    if (updated) await changed(id, 'updated', session);
    return updated;
  });
  if (!product) throw new NotFoundError('Product not found');
  log.info({ actor, productId: id }, 'Product updated');
  return product;
}

export async function remove(id: string, actor: string): Promise<void> {
  log.debug({ productId: id, actor }, 'Delete: got a product deletion');
  const deleted = await inTransaction(async session => {
    if (!(await products.deleteById(id, session))) return false;
    await changed(id, 'deleted', session);
    return true;
  });
  if (!deleted) throw new NotFoundError('Product not found');
  log.info({ actor, productId: id }, 'Product deleted');
}
