import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { optionalAuth, requirePermission } from '../auth/auth.guards';
import * as controller from './pricing.controller';
import {
  IdParamsSchema,
  PricingQuoteRequestSchema,
  PromotionInputSchema,
  PromotionListQuerySchema,
  PromotionSimulationSchema,
  PromotionUpdateSchema,
} from './pricing.schemas';
import * as promotions from './promotions.controller';

export function pricingRoutes(): Router {
  const router = Router();
  router.post('/quote', optionalAuth, validate({ body: PricingQuoteRequestSchema }), handler(controller.quote));
  return router;
}

export function adminPromotionsRoutes(): Router {
  const router = Router();
  router.use(requirePermission('promotions:write'));
  router.get('/', validate({ query: PromotionListQuerySchema }), handler(promotions.list));
  router.post('/', validate({ body: PromotionInputSchema }), handler(promotions.create));
  router.post('/simulate', validate({ body: PromotionSimulationSchema }), handler(promotions.simulate));
  router.get('/:id', validate({ params: IdParamsSchema }), handler(promotions.get));
  router.get('/:id/versions', validate({ params: IdParamsSchema }), handler(promotions.versions));
  router.put('/:id', validate({ params: IdParamsSchema, body: PromotionUpdateSchema }), handler(promotions.update));
  router.delete('/:id', validate({ params: IdParamsSchema }), handler(promotions.archive));
  return router;
}
