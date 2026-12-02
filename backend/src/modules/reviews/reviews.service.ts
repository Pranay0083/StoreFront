import type { ReviewInput } from '@storefront/contracts';
import { ForbiddenError, NotFoundError } from '../../core/errors';
import type { AuthUser } from '../../core/http/types';
import { logger } from '../../core/logger';
import type { TransactionRunner } from '../../core/persistence/transaction';
import type * as catalogService from '../catalog/catalog.service';
import type { PurchaseVerifier } from './purchase-verifier';
import type { ReviewRecord } from './review.model';
import type { ReviewRepository } from './review.repository';

// Transitional: this class still receives the catalog (now a function module) as a dependency.
type CatalogService = typeof catalogService;

interface ReviewResult {
  rating: number;
  numReviews: number;
  verifiedPurchase: true;
}

export class ReviewsService {
  constructor(
    private readonly reviews: ReviewRepository,
    private readonly catalog: Pick<CatalogService, 'findById' | 'applyRating'>,
    private readonly purchases: PurchaseVerifier,
    private readonly tx: TransactionRunner,
  ) {}

  listForProduct(productId: string, limit?: number): Promise<ReviewRecord[]> {
    return this.reviews.listForProduct(productId, limit);
  }

  async submit(input: ReviewInput, user: AuthUser): Promise<ReviewResult> {
    const product = await this.catalog.findById(input.productId);
    if (!product) throw new NotFoundError('Product not found');
    const productId = String(product._id);
    if (!(await this.purchases.hasReceived(user.id, productId))) {
      throw new ForbiddenError('Only customers who have received this product can review it');
    }

    const { previous, summary } = await this.tx.run(async session => {
      const review = { rating: input.rating, comment: input.comment, userName: user.name, verifiedPurchase: true };
      const replaced = await this.reviews.upsert(productId, user.id, review, session);
      const delta = { sum: input.rating - (replaced?.rating ?? 0), count: replaced ? 0 : 1 };
      return { previous: replaced, summary: await this.catalog.applyRating(productId, delta, session) };
    });
    logger.info({ userId: user.id, productId, rating: input.rating, updated: !!previous }, 'Review submitted');
    return { ...summary, verifiedPurchase: true };
  }
}
