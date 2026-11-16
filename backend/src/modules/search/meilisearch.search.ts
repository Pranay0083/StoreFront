import type { FacetCount, ProductSort, ProductSuggestion } from '@storefront/contracts';
import { Meilisearch, type Index } from 'meilisearch';
import { SORT_FIELDS } from '../catalog/product-cursor';
import type { ProductRecord } from '../catalog/product.model';
import type { ProductSearchResults, ProductTextQuery } from '../catalog/product-search';
import type { ProductRepository } from '../catalog/product.repository';
import type { SearchProvider } from './search.provider';

interface ProductDocument {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: string;
  price: number;
  rating: number;
  featured: boolean;
  sizesInStock: string[];
  createdAtTs: number;
  image?: string;
}

const sortRule = (sort: ProductSort) => {
  const { field, direction } = SORT_FIELDS[sort];
  return `${field === 'createdAt' ? 'createdAtTs' : field}:${direction === 1 ? 'asc' : 'desc'}`;
};

const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function toDocument(p: ProductRecord): ProductDocument {
  return {
    id: String(p._id),
    slug: p.slug,
    title: p.title,
    description: p.description ?? '',
    category: p.category,
    price: p.price,
    rating: p.rating ?? 0,
    featured: Boolean(p.featured),
    sizesInStock: (p.sizes ?? []).filter(s => (s.stock ?? 0) > 0).map(s => String(s.size)),
    createdAtTs: p.createdAt ? new Date(p.createdAt).getTime() : 0,
    ...(p.images?.[0] && { image: p.images[0] }),
  };
}

const facetCounts = (distribution: Record<string, number> | undefined): FacetCount[] =>
  Object.entries(distribution ?? {})
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

/** Meilisearch provider: typo-tolerant relevance, prefix search for autocomplete, native facet counts. */
export class MeilisearchProvider implements SearchProvider {
  readonly name = 'meilisearch' as const;
  readonly requiresIndexing = true;
  private readonly client: Meilisearch;
  private readonly index_: Index<ProductDocument>;

  private readonly indexUid: string;

  constructor(
    config: { host: string; apiKey?: string; indexUid: string },
    private readonly products: Pick<ProductRepository, 'findManyByIds'>,
    private readonly waitForTasks = false,
  ) {
    this.client = new Meilisearch({ host: config.host, ...(config.apiKey && { apiKey: config.apiKey }) });
    this.indexUid = config.indexUid;
    this.index_ = this.client.index<ProductDocument>(config.indexUid);
  }

  async configure(): Promise<void> {
    await this.client.createIndex(this.indexUid, { primaryKey: 'id' }).waitTask();
    await this.index_
      .updateSettings({
        searchableAttributes: ['title', 'category', 'description'],
        filterableAttributes: ['category', 'sizesInStock', 'price', 'featured'],
        sortableAttributes: ['price', 'createdAtTs', 'rating'],
        rankingRules: ['sort', 'words', 'typo', 'proximity', 'attribute', 'exactness'],
        displayedAttributes: ['id', 'slug', 'title', 'category', 'price'],
        typoTolerance: { enabled: true, minWordSizeForTypos: { oneTypo: 4, twoTypos: 8 } },
      })
      .waitTask();
  }

  /** Meilisearch ranks and counts; the products themselves are loaded from Mongo in its order. */
  async search(query: ProductTextQuery): Promise<ProductSearchResults> {
    const filter: string[] = [];
    if (query.category) filter.push(`category = ${quote(query.category)}`);
    if (query.size) filter.push(`sizesInStock = ${quote(query.size)}`);
    if (query.minPrice) filter.push(`price >= ${query.minPrice}`);
    if (query.maxPrice) filter.push(`price <= ${query.maxPrice}`);
    if (query.featured) filter.push('featured = true');
    const res = await this.index_.search(query.q, {
      filter,
      limit: query.limit,
      offset: (query.page - 1) * query.limit,
      facets: ['category', 'sizesInStock'],
      attributesToRetrieve: ['id'],
      ...(query.sort && { sort: [sortRule(query.sort)] }),
    });
    const found = new Map((await this.products.findManyByIds(res.hits.map(h => h.id))).map(p => [String(p._id), p]));
    return {
      items: res.hits.map(h => found.get(h.id)).filter((p): p is ProductRecord => Boolean(p)),
      total: res.estimatedTotalHits ?? res.hits.length,
      facets: { categories: facetCounts(res.facetDistribution?.category), sizes: facetCounts(res.facetDistribution?.sizesInStock) },
    };
  }

  async suggest(prefix: string, limit: number): Promise<ProductSuggestion[]> {
    if (!prefix.trim()) return [];
    const res = await this.index_.search(prefix, { limit, attributesToRetrieve: ['slug', 'title', 'category', 'price'] });
    return res.hits.map(h => ({ slug: h.slug, title: h.title, category: h.category, price: h.price }));
  }

  async index(products: ProductRecord[]): Promise<void> {
    if (!products.length) return;
    const task = this.index_.addDocuments(products.map(toDocument), { primaryKey: 'id' });
    if (this.waitForTasks) await task.waitTask();
    else await task;
  }

  async remove(productIds: string[]): Promise<void> {
    if (!productIds.length) return;
    const task = this.index_.deleteDocuments(productIds);
    if (this.waitForTasks) await task.waitTask();
    else await task;
  }

  ping(): Promise<boolean> {
    return this.client.isHealthy();
  }
}
