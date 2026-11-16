import type { ProductListQuery, ProductSuggestion, SearchFacets } from '@storefront/contracts';
import type { ProductRecord } from './product.model';

/** A list query with search text; the cursor is ignored, text results page by `page`. */
export type ProductTextQuery = ProductListQuery & { q: string };

export interface ProductSearchResults {
  items: ProductRecord[];
  total: number;
  facets: SearchFacets;
}

/** Full-text search over the catalog, implemented by the search module (Mongo text or Meilisearch). */
export interface ProductSearch {
  search(query: ProductTextQuery): Promise<ProductSearchResults>;
  suggest(prefix: string, limit: number): Promise<ProductSuggestion[]>;
}
