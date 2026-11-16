import { PromotionInputSchema } from '@storefront/contracts';
import { PromotionModel, type PromotionRecord } from '../../src/modules/pricing/promotion.model';

/**
 * A promotion as it would be stored, built from the input the admin API accepts (active unless
 * said otherwise), for tests that feed promotions to the pricing read side without a database.
 */
export function storedPromotion(input: Record<string, unknown>, redemptions = 0): PromotionRecord {
  const parsed = PromotionInputSchema.parse({ status: 'active', ...input });
  const now = new Date();
  return { ...new PromotionModel({ ...parsed, usedCount: redemptions }).toObject(), createdAt: now, updatedAt: now } as PromotionRecord;
}
