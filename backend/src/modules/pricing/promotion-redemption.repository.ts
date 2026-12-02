import { moduleLogger } from '../../core/logger';
import type { Session } from '../../core/persistence/transaction';
import { PromotionRedemptionModel, type PromotionRedemptionRecord, type RedeemedPromotion } from './promotion-redemption.model';

const log = moduleLogger('pricing.redemptions.db');

type NewRedemption = {
  orderId: string;
  userId: string;
  promotions: Array<Omit<RedeemedPromotion, 'promotionId'> & { promotionId: string }>;
};

/** One row per order: it is what makes counting and giving back an order's promotion uses idempotent. */
export async function record(redemption: NewRedemption, session: Session): Promise<void> {
  log.debug(
    { orderId: redemption.orderId, promotions: redemption.promotions.map(p => p.promotionId) },
    'DB promotion_redemptions.create: recording the order’s promotion uses',
  );
  await PromotionRedemptionModel.create([redemption], { session });
}

/** Marks the order's redemption released; returns it only if this caller won the release. */
export async function release(orderId: string, session: Session): Promise<PromotionRedemptionRecord | null> {
  log.debug({ orderId }, 'DB promotion_redemptions.findOneAndUpdate: releasing the order’s promotion uses if still reserved');
  const released = await PromotionRedemptionModel.findOneAndUpdate(
    { orderId, status: 'reserved' },
    { $set: { status: 'released', releasedAt: new Date() } },
    { session, new: true },
  ).lean<PromotionRedemptionRecord>();
  log.debug({ orderId, released: !!released }, 'DB promotion_redemptions.findOneAndUpdate: done');
  return released;
}
