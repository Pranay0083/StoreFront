import type { Wiring } from '../../core/lifecycle';
import { moduleLogger } from '../../core/logger';
import * as products from '../catalog/product.repository';
import { searchEngine } from './search.engine';
import type { SearchProvider } from './search.provider';

/*
 * Keeps an external search index in sync with the catalog. A no-op for Mongo, which searches the
 * products collection itself.
 */

const log = moduleLogger('search.indexer');

const INDEX_PRODUCTS_JOB = 'search.index-products';

/** Upserts products that still exist and removes the rest. */
export async function indexProducts(productIds: string[], engine: SearchProvider = searchEngine()): Promise<void> {
  const ids = [...new Set(productIds)];
  log.debug({ engine: engine.name, products: ids.length }, 'Index: loading the changed products');
  const found = await products.findManyByIds(ids);
  const present = new Set(found.map(p => String(p._id)));
  const gone = ids.filter(id => !present.has(id));
  log.debug({ upserting: found.length, removing: gone.length }, 'Index: upserting the products that exist, removing the deleted ones');
  await engine.index(found);
  await engine.remove(gone);
}

export async function reindexAll(batchSize = 500, engine: SearchProvider = searchEngine()): Promise<number> {
  log.debug({ engine: engine.name, batchSize }, 'Reindex: configuring the index, then indexing every product in batches');
  await engine.configure();
  let indexed = 0;
  let after: string | undefined;
  for (;;) {
    const batch = await products.findPage(after, batchSize);
    if (!batch.length) {
      log.debug({ indexed }, 'Reindex: done');
      return indexed;
    }
    await engine.index(batch);
    indexed += batch.length;
    after = String(batch.at(-1)!._id);
    log.debug({ indexed }, 'Reindex: batch indexed');
  }
}

/** Reindexes on catalog edits and stock moves; a no-op for providers without an index. */
export function registerSearchIndexer({ bus, jobs }: Wiring, engine: SearchProvider = searchEngine()): void {
  if (!engine.requiresIndexing) {
    log.debug({ engine: engine.name }, 'Indexer: the engine keeps no separate index, nothing to register');
    return;
  }
  jobs.register<{ productIds: string[] }>({
    name: INDEX_PRODUCTS_JOB,
    queue: 'maintenance',
    attempts: 8,
    backoffMs: 10_000,
    handler: ({ productIds }) => indexProducts(productIds, engine),
  });
  const enqueue = (productIds: string[]) => {
    if (!productIds.length) return Promise.resolve();
    log.debug({ products: productIds.length }, 'Indexer: queueing a reindex of the changed products');
    return jobs.enqueue(INDEX_PRODUCTS_JOB, { productIds });
  };
  bus.subscribe('ProductChanged', 'search.index-changed-product', e => enqueue([e.payload.productId]));
  bus.subscribe('StockChanged', 'search.index-stock', e => enqueue(e.payload.productIds));
}
