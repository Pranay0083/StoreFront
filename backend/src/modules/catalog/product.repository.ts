import {
  isObjectId,
  type Category,
  type FacetCount,
  type ProductInput,
  type ProductSelector,
  type ProductSuggestion,
} from '@storefront/contracts';
import type { FilterQuery } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import type { Session } from '../../core/persistence/transaction';
import { escapeRegex } from '../../core/text';
import { inStockFilter, SIZE_IN_STOCK } from '../inventory/stock';
import { ProductModel, type ProductRecord } from './product.model';
import { ProductQueryBuilder, type ProductQuery } from './product-query.builder';
import type { ProductSearchResults, ProductTextQuery } from './product-search';

const log = moduleLogger('catalog.products');

interface FacetedRow {
  items: ProductRecord[];
  total: Array<{ n: number }>;
  categories: Array<{ _id: string; count: number }>;
  sizes: Array<{ _id: string; count: number }>;
}

const toFacets = (rows: Array<{ _id: string; count: number }>): FacetCount[] => rows.map(r => ({ value: r._id, count: r.count }));

export async function find(q: ProductQuery): Promise<ProductRecord[]> {
  log.debug({ filter: q.filter, sort: q.sort, skip: q.skip, limit: q.limit }, 'DB products.find: loading a page of products');
  const products = await ProductModel.find(q.filter).sort(q.sort).skip(q.skip).limit(q.limit).lean<ProductRecord[]>();
  log.debug({ found: products.length }, 'DB products.find: done');
  return products;
}

export async function count(filter: FilterQuery<ProductRecord>): Promise<number> {
  log.debug({ filter }, 'DB products.count: counting the matching products');
  const total = await ProductModel.countDocuments(filter);
  log.debug({ total }, 'DB products.count: done');
  return total;
}

export async function findById(id: string, session?: Session): Promise<ProductRecord | null> {
  log.debug({ productId: id, inTransaction: !!session }, 'DB products.findById: loading the product');
  const product = await ProductModel.findById(id)
    .session(session ?? null)
    .lean<ProductRecord>();
  log.debug({ productId: id, found: !!product }, 'DB products.findById: done');
  return product;
}

export async function findManyByIds(ids: readonly string[]): Promise<ProductRecord[]> {
  log.debug({ ids: ids.length }, 'DB products.find: loading products by id');
  const products = await ProductModel.find({ _id: { $in: ids } }).lean<ProductRecord[]>();
  log.debug({ asked: ids.length, found: products.length }, 'DB products.find: done');
  return products;
}

export function topRatedInCategory(category: string, limit: number): Promise<ProductRecord[]> {
  log.debug({ category, limit }, 'Products: best-rated products of the category');
  return find(new ProductQueryBuilder().inCategory(category).sortBy('rating').page(1, limit).build());
}

export async function findBySlug(slug: string): Promise<ProductRecord | null> {
  log.debug({ slug }, 'DB products.findOne: loading the product by slug');
  const product = await ProductModel.findOne({ slug }).lean<ProductRecord>();
  log.debug({ slug, found: !!product }, 'DB products.findOne: done');
  return product;
}

/** Cheapest products with a size holding at least `minStock` units that match any selector; no selectors match every product. */
export async function findCheapestInStock(
  selectors: readonly ProductSelector[],
  options: { limit: number; minStock?: number; createdBefore?: Date },
): Promise<ProductRecord[]> {
  const anyOf = selectors.flatMap(s => [
    ...(s.productIds?.length ? [{ _id: { $in: s.productIds.filter(isObjectId) } }] : []),
    ...(s.slugs?.length ? [{ slug: { $in: s.slugs } }] : []),
    ...(s.categories?.length ? [{ category: { $in: s.categories } }] : []),
  ]);
  log.debug({ selectors: selectors.length, ...options }, 'DB products.find: loading the cheapest in-stock products for the selectors');
  const products = await ProductModel.find({
    ...(anyOf.length && { $or: anyOf }),
    ...inStockFilter({ minStock: options.minStock }),
    ...(options.createdBefore && { createdAt: { $lte: options.createdBefore } }),
  })
    .sort({ price: 1, _id: 1 })
    .limit(options.limit)
    .lean<ProductRecord[]>();
  log.debug({ found: products.length }, 'DB products.find: done');
  return products;
}

export async function existsBySlug(slug: string): Promise<boolean> {
  log.debug({ slug }, 'DB products.exists: checking whether the slug is taken');
  const exists = (await ProductModel.exists({ slug })) !== null;
  log.debug({ slug, exists }, 'DB products.exists: done');
  return exists;
}

export async function create(input: ProductInput & { slug: string }, session?: Session): Promise<ProductRecord> {
  log.debug({ slug: input.slug, sizes: input.sizes.length }, 'DB products.create: inserting the product');
  const [doc] = await ProductModel.create([input], { session });
  log.debug({ productId: String(doc._id) }, 'DB products.create: done');
  return doc.toObject() as ProductRecord;
}

export async function update(id: string, patch: Partial<ProductInput>, session?: Session): Promise<ProductRecord | null> {
  log.debug({ productId: id, fields: Object.keys(patch) }, 'DB products.findByIdAndUpdate: applying the edit');
  const product = await ProductModel.findByIdAndUpdate(id, patch, { new: true, runValidators: true, session }).lean<ProductRecord>();
  log.debug({ productId: id, found: !!product }, 'DB products.findByIdAndUpdate: done');
  return product;
}

export async function deleteById(id: string, session?: Session): Promise<boolean> {
  log.debug({ productId: id }, 'DB products.findByIdAndDelete: deleting the product');
  const deleted = (await ProductModel.findByIdAndDelete(id, { session })) !== null;
  log.debug({ productId: id, deleted }, 'DB products.findByIdAndDelete: done');
  return deleted;
}

/** Keyset batches in _id order. */
export async function findPage(afterId: string | undefined, limit: number): Promise<ProductRecord[]> {
  log.debug({ afterId: afterId ?? null, limit }, 'DB products.find: loading the next batch in _id order');
  const products = await ProductModel.find(afterId ? { _id: { $gt: afterId } } : {})
    .sort({ _id: 1 })
    .limit(limit)
    .lean<ProductRecord[]>();
  log.debug({ found: products.length }, 'DB products.find: done');
  return products;
}

/**
 * One page of a text query with category and in-stock size counts over all matches. `words`
 * matches any title word instead of the stemmed `$text` index; results without an explicit sort
 * are ranked by text relevance.
 */
export async function searchText(query: ProductTextQuery, match: 'all' | 'text' | 'words'): Promise<ProductSearchResults> {
  const builder = ProductQueryBuilder.filteredBy(query);
  if (match === 'all') builder.matchingText(query.q).containingEveryWord(query.q);
  else if (match === 'text') builder.matchingText(query.q);
  else builder.titleMatchingAnyWord(query.q);
  const { filter, sort, skip, limit } = builder.sortBy(query.sort).rankByRelevance(!query.sort).page(query.page, query.limit).build();
  log.debug({ q: query.q, match, page: query.page, limit }, 'DB products.aggregate: text search with facet counts');
  const [row] = await ProductModel.aggregate<FacetedRow>([
    { $match: filter },
    {
      $facet: {
        items: [{ $sort: sort }, { $skip: skip }, { $limit: limit }],
        total: [{ $count: 'n' }],
        categories: [{ $group: { _id: '$category', count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } }],
        sizes: [
          { $unwind: '$sizes' },
          { $match: SIZE_IN_STOCK },
          { $group: { _id: '$sizes.size', count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ],
      },
    },
  ]);
  const total = row.total[0]?.n ?? 0;
  log.debug({ q: query.q, match, total, returned: row.items.length }, 'DB products.aggregate: done');
  return { items: row.items, total, facets: { categories: toFacets(row.categories), sizes: toFacets(row.sizes) } };
}

/** Best-rated products with a title word starting with `prefix`, for autocomplete. */
export async function suggestByTitle(prefix: string, limit: number): Promise<ProductSuggestion[]> {
  log.debug({ prefix, limit }, 'DB products.find: titles with a word starting with the prefix');
  const suggestions = await ProductModel.find(
    { title: { $regex: `(^|\\s)${escapeRegex(prefix)}`, $options: 'i' } },
    { _id: 0, slug: 1, title: 1, category: 1, price: 1 },
  )
    .sort({ rating: -1, _id: 1 })
    .limit(limit)
    .lean<ProductSuggestion[]>();
  log.debug({ prefix, found: suggestions.length }, 'DB products.find: done');
  return suggestions;
}

export async function categoryCounts(): Promise<Category[]> {
  log.debug('DB products.aggregate: counting products per category');
  const rows = await ProductModel.aggregate<{ _id: string; count: number }>([
    { $group: { _id: '$category', count: { $sum: 1 } } },
    { $sort: { _id: 1 } },
  ]);
  log.debug({ categories: rows.length }, 'DB products.aggregate: done');
  return rows.map(r => ({ name: r._id, count: r.count }));
}

/**
 * Adjusts the rating aggregate in one atomic document update, so concurrent reviews never
 * overwrite each other.
 */
export async function applyRatingDelta(
  id: string,
  sumDelta: number,
  countDelta: number,
  session?: Session,
): Promise<{ rating: number; numReviews: number }> {
  log.debug({ productId: id, sumDelta, countDelta }, 'DB products.findOneAndUpdate: folding a rating change into the average');
  const updated = await ProductModel.findOneAndUpdate(
    { _id: id },
    [
      { $set: { ratingSum: { $add: ['$ratingSum', sumDelta] }, numReviews: { $add: ['$numReviews', countDelta] } } },
      {
        $set: {
          rating: { $cond: [{ $gt: ['$numReviews', 0] }, { $round: [{ $divide: ['$ratingSum', '$numReviews'] }, 1] }, 0] },
        },
      },
    ],
    { new: true, projection: { rating: 1, numReviews: 1 }, session },
  ).lean<{ rating: number; numReviews: number }>();
  const summary = { rating: updated?.rating ?? 0, numReviews: updated?.numReviews ?? 0 };
  log.debug({ productId: id, ...summary }, 'DB products.findOneAndUpdate: done');
  return summary;
}
