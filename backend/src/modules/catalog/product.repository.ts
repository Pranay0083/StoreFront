import {
  isObjectId,
  type Category,
  type FacetCount,
  type ProductInput,
  type ProductSelector,
  type ProductSuggestion,
} from '@storefront/contracts';
import type { FilterQuery } from 'mongoose';
import type { Session } from '../../core/persistence/transaction';
import { escapeRegex } from '../../core/text';
import { inStockFilter, SIZE_IN_STOCK } from '../inventory/stock';
import { ProductModel, type ProductRecord } from './product.model';
import { ProductQueryBuilder, type ProductQuery } from './product-query.builder';
import type { ProductSearchResults, ProductTextQuery } from './product-search';

interface FacetedRow {
  items: ProductRecord[];
  total: Array<{ n: number }>;
  categories: Array<{ _id: string; count: number }>;
  sizes: Array<{ _id: string; count: number }>;
}

const toFacets = (rows: Array<{ _id: string; count: number }>): FacetCount[] => rows.map(r => ({ value: r._id, count: r.count }));

export class ProductRepository {
  find(q: ProductQuery): Promise<ProductRecord[]> {
    return ProductModel.find(q.filter).sort(q.sort).skip(q.skip).limit(q.limit).lean<ProductRecord[]>();
  }

  count(filter: FilterQuery<ProductRecord>): Promise<number> {
    return ProductModel.countDocuments(filter);
  }

  findById(id: string, session?: Session): Promise<ProductRecord | null> {
    return ProductModel.findById(id)
      .session(session ?? null)
      .lean<ProductRecord>();
  }

  findManyByIds(ids: readonly string[]): Promise<ProductRecord[]> {
    return ProductModel.find({ _id: { $in: ids } }).lean<ProductRecord[]>();
  }

  findBySlug(slug: string): Promise<ProductRecord | null> {
    return ProductModel.findOne({ slug }).lean<ProductRecord>();
  }

  /** Cheapest products with a size holding at least `minStock` units that match any selector; no selectors match every product. */
  findCheapestInStock(
    selectors: readonly ProductSelector[],
    options: { limit: number; minStock?: number; createdBefore?: Date },
  ): Promise<ProductRecord[]> {
    const anyOf = selectors.flatMap(s => [
      ...(s.productIds?.length ? [{ _id: { $in: s.productIds.filter(isObjectId) } }] : []),
      ...(s.slugs?.length ? [{ slug: { $in: s.slugs } }] : []),
      ...(s.categories?.length ? [{ category: { $in: s.categories } }] : []),
    ]);
    return ProductModel.find({
      ...(anyOf.length && { $or: anyOf }),
      ...inStockFilter({ minStock: options.minStock }),
      ...(options.createdBefore && { createdAt: { $lte: options.createdBefore } }),
    })
      .sort({ price: 1, _id: 1 })
      .limit(options.limit)
      .lean<ProductRecord[]>();
  }

  async existsBySlug(slug: string): Promise<boolean> {
    return (await ProductModel.exists({ slug })) !== null;
  }

  async create(input: ProductInput & { slug: string }, session?: Session): Promise<ProductRecord> {
    const [doc] = await ProductModel.create([input], { session });
    return doc.toObject() as ProductRecord;
  }

  update(id: string, patch: Partial<ProductInput>, session?: Session): Promise<ProductRecord | null> {
    return ProductModel.findByIdAndUpdate(id, patch, { new: true, runValidators: true, session }).lean<ProductRecord>();
  }

  async delete(id: string, session?: Session): Promise<boolean> {
    return (await ProductModel.findByIdAndDelete(id, { session })) !== null;
  }

  /** Keyset batches in _id order. */
  findPage(afterId: string | undefined, limit: number): Promise<ProductRecord[]> {
    return ProductModel.find(afterId ? { _id: { $gt: afterId } } : {})
      .sort({ _id: 1 })
      .limit(limit)
      .lean<ProductRecord[]>();
  }

  /**
   * One page of a text query with category and in-stock size counts over all matches. `words`
   * matches any title word instead of the stemmed `$text` index; results without an explicit sort
   * are ranked by text relevance.
   */
  async searchText(query: ProductTextQuery, match: 'text' | 'words'): Promise<ProductSearchResults> {
    const builder = ProductQueryBuilder.filteredBy(query);
    if (match === 'text') builder.matchingText(query.q);
    else builder.titleMatchingAnyWord(query.q);
    const { filter, sort, skip, limit } = builder.sortBy(query.sort).rankByRelevance(!query.sort).page(query.page, query.limit).build();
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
    return { items: row.items, total: row.total[0]?.n ?? 0, facets: { categories: toFacets(row.categories), sizes: toFacets(row.sizes) } };
  }

  /** Best-rated products with a title word starting with `prefix`, for autocomplete. */
  suggestByTitle(prefix: string, limit: number): Promise<ProductSuggestion[]> {
    return ProductModel.find(
      { title: { $regex: `(^|\\s)${escapeRegex(prefix)}`, $options: 'i' } },
      { _id: 0, slug: 1, title: 1, category: 1, price: 1 },
    )
      .sort({ rating: -1, _id: 1 })
      .limit(limit)
      .lean<ProductSuggestion[]>();
  }

  async categoryCounts(): Promise<Category[]> {
    const rows = await ProductModel.aggregate<{ _id: string; count: number }>([
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);
    return rows.map(r => ({ name: r._id, count: r.count }));
  }

  /**
   * Adjusts the rating aggregate in one atomic document update, so concurrent reviews never
   * overwrite each other. Products created before `ratingSum` existed seed it from rating × count.
   */
  async applyRatingDelta(
    id: string,
    sumDelta: number,
    countDelta: number,
    session?: Session,
  ): Promise<{ rating: number; numReviews: number }> {
    const sum = { $ifNull: ['$ratingSum', { $multiply: [{ $ifNull: ['$rating', 0] }, { $ifNull: ['$numReviews', 0] }] }] };
    const updated = await ProductModel.findOneAndUpdate(
      { _id: id },
      [
        { $set: { ratingSum: { $add: [sum, sumDelta] }, numReviews: { $add: [{ $ifNull: ['$numReviews', 0] }, countDelta] } } },
        {
          $set: {
            rating: { $cond: [{ $gt: ['$numReviews', 0] }, { $round: [{ $divide: ['$ratingSum', '$numReviews'] }, 1] }, 0] },
          },
        },
      ],
      { new: true, projection: { rating: 1, numReviews: 1 }, session },
    ).lean<{ rating: number; numReviews: number }>();
    return { rating: updated?.rating ?? 0, numReviews: updated?.numReviews ?? 0 };
  }
}
