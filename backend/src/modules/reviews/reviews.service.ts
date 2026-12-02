import type { ReviewInput } from '@storefront/contracts';
import { ForbiddenError, NotFoundError } from '../../core/errors';
import type { AuthUser } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import { inTransaction } from '../../core/persistence/transaction';
import * as catalog from '../catalog/catalog.service';
import * as orderQueries from '../orders/order-queries';
import type { ReviewRecord } from './review.model';
import * as reviews from './review.repository';

/*
 * Verified-purchase reviews: only a customer who has received the product may review it, once
 * (a second submission replaces the first). The product's rating is updated in the same transaction.
 */

const log = moduleLogger('reviews');

interface ReviewResult {
  rating: number;
  numReviews: number;
  verifiedPurchase: true;
}

export function listForProduct(productId: string, limit?: number): Promise<ReviewRecord[]> {
  return reviews.listForProduct(productId, limit);
}

export async function submit(input: ReviewInput, user: AuthUser): Promise<ReviewResult> {
  log.debug({ userId: user.id, productId: input.productId, rating: input.rating }, 'Submit review: got the review');
  const product = await catalog.findById(input.productId);
  if (!product) {
    log.debug({ productId: input.productId }, 'Submit review: rejected, the product does not exist');
    throw new NotFoundError('Product not found');
  }
  const productId = String(product._id);
  if (!(await orderQueries.hasReceived(user.id, productId))) {
    log.debug({ userId: user.id, productId }, 'Submit review: rejected, the user has not received this product');
    throw new ForbiddenError('Only customers who have received this product can review it');
  }
  log.debug({ userId: user.id, productId }, 'Submit review: verified purchase, writing the review and the rating together');
  const { previous, summary } = await inTransaction(async session => {
    const review = { rating: input.rating, comment: input.comment, userName: user.name, verifiedPurchase: true };
    const replaced = await reviews.upsert(productId, user.id, review, session);
    // A replaced review changes the rating sum but not the count.
    const delta = { sum: input.rating - (replaced?.rating ?? 0), count: replaced ? 0 : 1 };
    return { previous: replaced, summary: await catalog.applyRating(productId, delta, session) };
  });
  log.info({ userId: user.id, productId, rating: input.rating, updated: !!previous }, 'Review submitted');
  return { ...summary, verifiedPurchase: true };
}
