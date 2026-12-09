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

  /**
   * Every meaningful word of the query must appear in the title, description or category, so
   * "linen shirt" means linen AND shirt. A trailing plural "s"/"es" is dropped so "shirts" finds "shirt".
   */
  containingEveryWord(q?: string): this {
    const words = meaningfulWords(q);
    if (words.length) {
      this.filter.$and = words.map(word => {
        // At the start of a word: "men" must not match "women"; "shirt" still matches "shirts".
        const pattern = { $regex: `\\b${escapeRegex(word)}`, $options: 'i' };
        return { $or: [{ title: pattern }, { description: pattern }, { category: pattern }] };
      });
    }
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

/** Words that carry no meaning in a product search ("shirts for men under the…"). */
const FILLER_WORDS = new Set([
  'a',
  'an',
  'and',
  'any',
  'for',
  'from',
  'in',
  'me',
  'my',
  'of',
  'on',
  'or',
  'show',
  'some',
  'the',
  'to',
  'under',
  'with',
]);

/** The query's words worth requiring: lower-cased, filler and one-letter words dropped, plurals singularised. */
export function meaningfulWords(q?: string): string[] {
  const words = (q ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(w => w.length > 1 && !FILLER_WORDS.has(w))
    .map(w =>
      w.length > 4 && w.endsWith('es') && !w.endsWith('ses')
        ? w.slice(0, -2)
        : w.length > 3 && w.endsWith('s') && !w.endsWith('ss')
          ? w.slice(0, -1)
          : w,
    );
  return [...new Set(words)];
}
