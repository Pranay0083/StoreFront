import type { ProductSuggestion } from '@storefront/contracts';
import type { ProductSearchResults, ProductTextQuery } from '../catalog/product-search';
import type { ProductRepository } from '../catalog/product.repository';
import type { SearchProvider } from './search.provider';

/** Default provider: Mongo `$text` with facet counts, falling back to title words when stemming finds nothing. */
export class MongoTextSearch implements SearchProvider {
  readonly name = 'mongo' as const;
  readonly requiresIndexing = false;

  constructor(private readonly products: Pick<ProductRepository, 'searchText' | 'suggestByTitle'>) {}

  async search(query: ProductTextQuery): Promise<ProductSearchResults> {
    const text = await this.products.searchText(query, 'text');
    if (text.total > 0 || !query.q.trim()) return text;
    return this.products.searchText(query, 'words');
  }

  async suggest(prefix: string, limit: number): Promise<ProductSuggestion[]> {
    const term = prefix.trim();
    return term ? this.products.suggestByTitle(term, limit) : [];
  }

  async index(): Promise<void> {}
  async remove(): Promise<void> {}
  async configure(): Promise<void> {}
  async ping(): Promise<boolean> {
    return true;
  }
}
