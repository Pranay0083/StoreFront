import type { ProductListQuery, ProductSort } from '@storefront/contracts';
import type { FilterQuery } from 'mongoose';
import { escapeRegex } from '../../core/text';
import { inStockFilter } from '../inventory/stock';
import { decodeCursor, keysetFilter, SORT_FIELDS } from './product-cursor';
import type { ProductRecord } from './product.model';

export interface ProductQuery {
  filter: FilterQuery<ProductRecord>;
  /** The filter without the keyset condition, for totals. */
  countFilter: FilterQuery<ProductRecord>;
  sort: Record<string, 1 | -1 | { $meta: 'textScore' }>;
  skip: number;
  limit: number;
}

/** `_id` breaks ties so pagination is deterministic (and keyset cursors are exact). */
const sortSpec = (sort: ProductSort): Record<string, 1 | -1> => {
  const { field, direction } = SORT_FIELDS[sort];
  return { [field]: direction, _id: direction };
};

export class ProductQueryBuilder {
  private readonly filter: FilterQuery<ProductRecord> = {};
  private sortName: ProductSort = 'newest';
  private relevance = false;
  private cursorFilter?: FilterQuery<ProductRecord>;
  private skipCount = 0;
  private limitCount = 24;

  static fromListQuery(q: ProductListQuery): ProductQueryBuilder {
    return ProductQueryBuilder.filteredBy(q).matchingText(q.q).sortBy(q.sort).page(q.page, q.limit).after(q.cursor);
  }

  /** Only the list query's filters: category, featured, in-stock size and price range. */
  static filteredBy(q: ProductListQuery): ProductQueryBuilder {
    return new ProductQueryBuilder()
      .inCategory(q.category)
      .featuredOnly(q.featured)
      .withSizeInStock(q.size)
      .priceBetween(q.minPrice, q.maxPrice);
  }

  inCategory(category?: string): this {
    if (category) this.filter.category = category;
    return this;
  }

  featuredOnly(featured?: boolean): this {
    if (featured) this.filter.featured = true;
    return this;
  }

  withSizeInStock(size?: string): this {
    if (size) Object.assign(this.filter, inStockFilter({ size }));
    return this;
  }

  priceBetween(min?: number, max?: number): this {
    if (!min && !max) return this;
    this.filter.price = { ...(min ? { $gte: min } : {}), ...(max ? { $lte: max } : {}) };
    return this;
  }

  matchingText(q?: string): this {
    if (q) this.filter.$text = { $search: q };
    return this;
  }

  titleMatchingAnyWord(q?: string): this {
    const words = q?.trim().split(/\s+/).filter(Boolean).map(escapeRegex) ?? [];
    if (words.length) this.filter.title = { $regex: words.join('|'), $options: 'i' };
    return this;
  }

  sortBy(sort?: ProductSort): this {
    this.sortName = sort && SORT_FIELDS[sort] ? sort : 'newest';
    return this;
  }

  /** Ranks text matches by how well they match instead of by the sort; not for keyset-paginated lists. */
  rankByRelevance(enabled = true): this {
    this.relevance = enabled;
    return this;
  }

  get sort(): ProductSort {
    return this.sortName;
  }

  /** Keyset pagination: continue after the cursor instead of skipping (call after sortBy). */
  after(cursor?: string): this {
    if (!cursor) return this;
    this.cursorFilter = keysetFilter(decodeCursor(cursor, this.sortName));
    this.skipCount = 0;
    return this;
  }

  page(page: number, limit: number): this {
    this.limitCount = limit;
    this.skipCount = (page - 1) * limit;
    return this;
  }

  build(): ProductQuery {
    const countFilter = { ...this.filter };
    const filter = this.cursorFilter ? { ...countFilter, $and: [this.cursorFilter] } : countFilter;
    const sort =
      this.relevance && '$text' in this.filter ? { score: { $meta: 'textScore' as const }, _id: 1 as const } : sortSpec(this.sortName);
    return { filter, countFilter, sort, skip: this.skipCount, limit: this.limitCount };
  }
}
