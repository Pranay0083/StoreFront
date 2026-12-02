import mongoose, { Schema } from 'mongoose';
import type { Association } from './association';

export interface RecommendationRecord {
  /** The product id the associations belong to. */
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

export const RecommendationModel = mongoose.model<RecommendationRecord>('Recommendation', recommendationSchema, 'recommendations');
