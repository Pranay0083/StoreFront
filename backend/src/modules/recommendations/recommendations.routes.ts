import { IdParamsSchema, MAX_RECOMMENDATIONS } from '@storefront/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requirePermission } from '../auth/auth.guards';
import * as controller from './recommendations.controller';

const DEFAULT_RECOMMENDATIONS = 4;
const RecommendationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_RECOMMENDATIONS).catch(DEFAULT_RECOMMENDATIONS),
});

export function recommendationsRoutes(): Router {
  const router = Router();
  router.get(
    '/:id/recommendations',
    validate({ params: IdParamsSchema, query: RecommendationsQuerySchema }),
    handler(controller.forProduct),
  );
  return router;
}

export function adminRecommendationsRoutes(): Router {
  const router = Router();
  router.post('/rebuild', requirePermission('catalog:write'), handler(controller.rebuild));
  return router;
}
