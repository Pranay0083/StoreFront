import type { ProductRecord } from '../catalog/product.model';
import type { ProductSearch } from '../catalog/product-search';

/**
 * A search engine for the catalog. Mongo needs no index maintenance; external engines report
 * `requiresIndexing` so catalog and stock changes are synced to them.
 */
export interface SearchProvider extends ProductSearch {
  readonly name: 'mongo' | 'meilisearch';
  readonly requiresIndexing: boolean;
  index(products: ProductRecord[]): Promise<void>;
  remove(productIds: string[]): Promise<void>;
  /** Idempotent: creates the index and applies settings. */
  configure(): Promise<void>;
  ping(): Promise<boolean>;
}
