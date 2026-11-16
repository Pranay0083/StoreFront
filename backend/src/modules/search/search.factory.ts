import type { ProductRepository } from '../catalog/product.repository';
import { MeilisearchProvider } from './meilisearch.search';
import { MongoTextSearch } from './mongo-text.search';
import type { SearchProvider } from './search.provider';
import { SearchIndexer } from './search-indexer';

/** The search engine chosen by configuration and the indexer that keeps it in sync. */
export function createSearch(
  config: { MEILI_URL?: string; MEILI_API_KEY?: string; MEILI_INDEX: string },
  products: ProductRepository,
  options: { waitForTasks?: boolean } = {},
): { engine: SearchProvider; indexer: SearchIndexer } {
  const engine = config.MEILI_URL
    ? new MeilisearchProvider(
        { host: config.MEILI_URL, apiKey: config.MEILI_API_KEY, indexUid: config.MEILI_INDEX },
        products,
        options.waitForTasks,
      )
    : new MongoTextSearch(products);
  return { engine, indexer: new SearchIndexer(engine, products) };
}
