import { PROMOTION_STATUSES } from '@storefront/contracts';
import { z } from 'zod';

export {
  IdParamsSchema,
  PricingQuoteRequestSchema,
  PromotionInputSchema,
  PromotionSimulationSchema,
  PromotionUpdateSchema,
} from '@storefront/contracts';

export const PromotionListQuerySchema = z.object({ status: z.enum(PROMOTION_STATUSES).optional().catch(undefined) });
