import { sizesInStock } from '@storefront/contracts';
import type { FacetCount, ProductSort } from '@storefront/contracts';
import { Meilisearch } from 'meilisearch';
import { moduleLogger } from '../../core/logger';
import { SORT_FIELDS } from '../catalog/product-cursor';
import type { ProductRecord } from '../catalog/product.model';
import * as products from '../catalog/product.repository';
import type { SearchProvider } from './search.provider';

const log = moduleLogger('search.meilisearch');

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
    sizesInStock: sizesInStock(p),
    createdAtTs: p.createdAt ? new Date(p.createdAt).getTime() : 0,
    ...(p.images?.[0] && { image: p.images[0] }),
  };
}

const facetCounts = (distribution: Record<string, number> | undefined): FacetCount[] =>
  Object.entries(distribution ?? {})
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

/**
 * Meilisearch provider: typo-tolerant relevance, prefix search for autocomplete, native facet counts.
 * `waitForTasks` makes writes wait until Meilisearch has applied them (the reindex CLI and tests).
 */
export function meilisearchSearch(config: { host: string; apiKey?: string; indexUid: string }, waitForTasks = false): SearchProvider {
  const client = new Meilisearch({ host: config.host, ...(config.apiKey && { apiKey: config.apiKey }) });
  const meiliIndex = client.index<ProductDocument>(config.indexUid);

  // The client gives up after 5 s by default; a cold Meilisearch (first `docker compose up`) can take longer.
  const wait = { timeout: 60_000 };
  const settle = async (task: ReturnType<typeof meiliIndex.addDocuments>) => {
    if (waitForTasks) await task.waitTask(wait);
    else await task;
  };

  return {
    name: 'meilisearch',
    requiresIndexing: true,

    async configure() {
      log.debug({ index: config.indexUid }, 'Meilisearch: creating the index and applying its settings');
      await client.createIndex(config.indexUid, { primaryKey: 'id' }).waitTask(wait);
      await meiliIndex
        .updateSettings({
          searchableAttributes: ['title', 'category', 'description'],
          filterableAttributes: ['category', 'sizesInStock', 'price', 'featured'],
          sortableAttributes: ['price', 'createdAtTs', 'rating'],
          rankingRules: ['sort', 'words', 'typo', 'proximity', 'attribute', 'exactness'],
          displayedAttributes: ['id', 'slug', 'title', 'category', 'price'],
          typoTolerance: { enabled: true, minWordSizeForTypos: { oneTypo: 4, twoTypos: 8 } },
        })
        .waitTask(wait);
      log.debug({ index: config.indexUid }, 'Meilisearch: index configured');
    },

    /** Meilisearch ranks and counts; the products themselves are loaded from Mongo in its order. */
    async search(query) {
      const filter: string[] = [];
      if (query.category) filter.push(`category = ${quote(query.category)}`);
      if (query.size) filter.push(`sizesInStock = ${quote(query.size)}`);
      if (query.minPrice) filter.push(`price >= ${query.minPrice}`);
      if (query.maxPrice) filter.push(`price <= ${query.maxPrice}`);
      if (query.featured) filter.push('featured = true');
      log.debug({ q: query.q, filter, page: query.page, sort: query.sort ?? null }, 'Meilisearch: searching');
      const run = (matchingStrategy: 'all' | 'last') =>
        meiliIndex.search(query.q, {
          filter,
          limit: query.limit,
          offset: (query.page - 1) * query.limit,
          facets: ['category', 'sizesInStock'],
          attributesToRetrieve: ['id'],
          matchingStrategy,
          ...(query.sort && { sort: [sortRule(query.sort)] }),
        });
      // Every word first ("linen shirt" = linen AND shirt); only when nothing has them all, drop words from the end.
      let res = await run('all');
      if (!res.hits.length && query.q.trim()) {
        log.debug({ q: query.q }, 'Meilisearch: nothing has every word, retrying with words dropped from the end');
        res = await run('last');
      }
      log.debug(
        { q: query.q, hits: res.hits.length, estimatedTotal: res.estimatedTotalHits },
        'Meilisearch: got the hits, loading the products from Mongo',
      );
      const found = new Map((await products.findManyByIds(res.hits.map(h => h.id))).map(p => [String(p._id), p]));
      return {
        items: res.hits.map(h => found.get(h.id)).filter((p): p is ProductRecord => Boolean(p)),
        total: res.estimatedTotalHits ?? res.hits.length,
        facets: { categories: facetCounts(res.facetDistribution?.category), sizes: facetCounts(res.facetDistribution?.sizesInStock) },
      };
    },

    async suggest(prefix, limit) {
      if (!prefix.trim()) return [];
      log.debug({ prefix, limit }, 'Meilisearch: prefix search for suggestions');
      const res = await meiliIndex.search(prefix, { limit, attributesToRetrieve: ['slug', 'title', 'category', 'price'] });
      return res.hits.map(h => ({ slug: h.slug, title: h.title, category: h.category, price: h.price }));
    },

    async index(batch) {
      if (!batch.length) return;
      log.debug({ index: config.indexUid, products: batch.length, waitForTasks }, 'Meilisearch: upserting documents');
      await settle(meiliIndex.addDocuments(batch.map(toDocument), { primaryKey: 'id' }));
    },

    async remove(productIds) {
      if (!productIds.length) return;
      log.debug({ index: config.indexUid, products: productIds.length, waitForTasks }, 'Meilisearch: deleting documents');
      await settle(meiliIndex.deleteDocuments(productIds));
    },

    ping: () => client.isHealthy(),
  };
}
