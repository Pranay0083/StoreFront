import { moduleLogger } from '../../core/logger';
import type { Session } from '../../core/persistence/transaction';
import { ReviewModel, type ReviewRecord } from './review.model';

const log = moduleLogger('reviews.db');

interface ReviewWrite {
  rating: number;
  comment: string;
  userName: string;
  verifiedPurchase: boolean;
}

export async function listForProduct(productId: string, limit = 50): Promise<ReviewRecord[]> {
  log.debug({ productId, limit }, 'DB reviews.find: loading the newest reviews of the product');
  const reviews = await ReviewModel.find({ productId }).sort({ createdAt: -1 }).limit(limit).lean<ReviewRecord[]>();
  log.debug({ productId, found: reviews.length }, 'DB reviews.find: done');
  return reviews;
}

/** Inserts or replaces the user's review and returns the review it replaced, if any. */
export async function upsert(productId: string, userId: string, review: ReviewWrite, session?: Session): Promise<ReviewRecord | null> {
  log.debug({ productId, userId, rating: review.rating }, 'DB reviews.findOneAndUpdate: writing the user’s review (upsert)');
  const previous = await ReviewModel.findOneAndUpdate(
    { productId, userId },
    { $set: review },
    { upsert: true, new: false, session },
  ).lean<ReviewRecord>();
  log.debug({ productId, userId, replaced: !!previous }, 'DB reviews.findOneAndUpdate: done');
  return previous;
}
