import type { ProductSuggestion } from '@storefront/contracts';
import { moduleLogger } from '../../core/logger';
import type { ProductSearchResults, ProductTextQuery } from '../catalog/product-search';
import * as products from '../catalog/product.repository';
import type { SearchProvider } from './search.provider';

const log = moduleLogger('search.mongo');

async function search(query: ProductTextQuery): Promise<ProductSearchResults> {
  if (!query.q.trim()) return products.searchText(query, 'text');
  log.debug({ q: query.q }, 'Mongo search: products containing every word of the query');
  const all = await products.searchText(query, 'all');
  if (all.total > 0) return all;
  log.debug({ q: query.q }, 'Mongo search: nothing has every word, trying any word on the stemmed $text index');
  const text = await products.searchText(query, 'text');
  if (text.total > 0) return text;
  log.debug({ q: query.q }, 'Mongo search: nothing found, falling back to title words');
  return products.searchText(query, 'words');
}

async function suggest(prefix: string, limit: number): Promise<ProductSuggestion[]> {
  const term = prefix.trim();
  log.debug({ prefix: term, limit }, 'Mongo suggest: titles starting with the prefix');
  return term ? products.suggestByTitle(term, limit) : [];
}

/**
 * Default provider, narrowest match first: every word of the query, then any word on the stemmed `$text` index,
 * then any title word (for partial words the stemmer misses). Each step runs only when the one before found nothing.
 */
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
