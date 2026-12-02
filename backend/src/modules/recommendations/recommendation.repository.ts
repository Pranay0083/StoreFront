import { moduleLogger } from '../../core/logger';
import type { Association } from './association';
import { RecommendationModel, type RecommendationRecord } from './recommendation.model';

const log = moduleLogger('recommendations.db');

/** Replaces every product's associations with this run's, dropping products the run no longer covers. */
export async function replaceAll(rules: ReadonlyMap<string, Association[]>, computedAt: Date): Promise<void> {
  const ops = [...rules].map(([productId, items]) => ({
    replaceOne: { filter: { _id: productId }, replacement: { _id: productId, items, computedAt }, upsert: true },
  }));
  log.debug({ products: ops.length, computedAt }, 'DB recommendations.bulkWrite: storing this run’s associations');
  if (ops.length) await RecommendationModel.bulkWrite(ops, { ordered: false });
  const stale = await RecommendationModel.deleteMany({ computedAt: { $lt: computedAt } });
  log.debug({ removedStale: stale.deletedCount }, 'DB recommendations.deleteMany: dropped products the run no longer covers');
}

export async function associationsFor(productId: string): Promise<Association[]> {
  log.debug({ productId }, 'DB recommendations.findById: loading the product’s associations');
  const record = await RecommendationModel.findById(productId).lean<RecommendationRecord>();
  log.debug({ productId, associations: record?.items.length ?? 0 }, 'DB recommendations.findById: done');
  return record?.items ?? [];
}
