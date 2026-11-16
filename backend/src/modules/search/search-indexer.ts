import type { EventBus } from '../../core/events/event-bus';
import type { JobQueue } from '../../core/queue/job-queue';
import type { ProductRepository } from '../catalog/product.repository';
import type { SearchProvider } from './search.provider';

const INDEX_PRODUCTS_JOB = 'search.index-products';

/** Keeps an external search index in sync with the catalog. */
export class SearchIndexer {
  constructor(
    private readonly provider: SearchProvider,
    private readonly products: Pick<ProductRepository, 'findManyByIds' | 'findPage'>,
  ) {}

  /** Upserts products that still exist and removes the rest. */
  async indexProducts(productIds: string[]): Promise<void> {
    const ids = [...new Set(productIds)];
    const found = await this.products.findManyByIds(ids);
    const present = new Set(found.map(p => String(p._id)));
    await this.provider.index(found);
    await this.provider.remove(ids.filter(id => !present.has(id)));
  }

  async reindexAll(batchSize = 500): Promise<number> {
    await this.provider.configure();
    let indexed = 0;
    let after: string | undefined;
    for (;;) {
      const batch = await this.products.findPage(after, batchSize);
      if (!batch.length) return indexed;
      await this.provider.index(batch);
      indexed += batch.length;
      after = String(batch.at(-1)!._id);
    }
  }

  /** Reindexes on catalog edits and stock moves; a no-op for providers without an index. */
  register(bus: EventBus, jobs: JobQueue): void {
    if (!this.provider.requiresIndexing) return;
    jobs.register<{ productIds: string[] }>({
      name: INDEX_PRODUCTS_JOB,
      queue: 'maintenance',
      attempts: 8,
      backoffMs: 10_000,
      handler: ({ productIds }) => this.indexProducts(productIds),
    });
    const enqueue = (productIds: string[]) => (productIds.length ? jobs.enqueue(INDEX_PRODUCTS_JOB, { productIds }) : Promise.resolve());
    bus.subscribe('ProductChanged', 'search.index-changed-product', e => enqueue([e.payload.productId]));
    bus.subscribe('StockChanged', 'search.index-stock', e => enqueue(e.payload.productIds));
  }
}
