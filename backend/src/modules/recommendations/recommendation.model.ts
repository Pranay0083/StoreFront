import mongoose, { Schema } from 'mongoose';
import type { Association } from './association';

interface RecommendationRecord {
  _id: string;
  items: Association[];
  computedAt: Date;
}

const recommendationSchema = new Schema<RecommendationRecord>(
  {
    _id: { type: String, required: true },
    items: [{ _id: false, productId: String, pairCount: Number, support: Number, confidence: Number, lift: Number }],
    computedAt: { type: Date, required: true },
  },
  { versionKey: false },
);
recommendationSchema.index({ computedAt: 1 });
const RecommendationModel = mongoose.model<RecommendationRecord>('Recommendation', recommendationSchema, 'recommendations');

export class RecommendationRepository {
  /** Replaces every product's associations with this run's, dropping products the run no longer covers. */
  async replaceAll(rules: ReadonlyMap<string, Association[]>, computedAt: Date): Promise<void> {
    const ops = [...rules].map(([productId, items]) => ({
      replaceOne: { filter: { _id: productId }, replacement: { _id: productId, items, computedAt }, upsert: true },
    }));
    if (ops.length) await RecommendationModel.bulkWrite(ops, { ordered: false });
    await RecommendationModel.deleteMany({ computedAt: { $lt: computedAt } });
  }

  async associationsFor(productId: string): Promise<Association[]> {
    return (await RecommendationModel.findById(productId).lean<RecommendationRecord>())?.items ?? [];
  }
}
