import type { ProductSuggestion } from '@storefront/contracts';
import { moduleLogger } from '../../core/logger';
import type { ProductSearchResults, ProductTextQuery } from '../catalog/product-search';
import * as products from '../catalog/product.repository';
import type { SearchProvider } from './search.provider';

const log = moduleLogger('search.mongo');

async function search(query: ProductTextQuery): Promise<ProductSearchResults> {
  log.debug({ q: query.q }, 'Mongo search: trying the stemmed $text index');
  const text = await products.searchText(query, 'text');
  if (text.total > 0 || !query.q.trim()) return text;
  log.debug({ q: query.q }, 'Mongo search: nothing found, falling back to title words');
  return products.searchText(query, 'words');
}

async function suggest(prefix: string, limit: number): Promise<ProductSuggestion[]> {
  const term = prefix.trim();
  log.debug({ prefix: term, limit }, 'Mongo suggest: titles starting with the prefix');
  return term ? products.suggestByTitle(term, limit) : [];
}

/** Default provider: Mongo `$text` with facet counts, falling back to title words when stemming finds nothing. */
export const mongoTextSearch: SearchProvider = {
  name: 'mongo',
  requiresIndexing: false,
  search,
  suggest,
  // Mongo searches the products collection itself, so there is no separate index to maintain.
  index: async () => {},
  remove: async () => {},
  configure: async () => {},
  ping: async () => true,
};
