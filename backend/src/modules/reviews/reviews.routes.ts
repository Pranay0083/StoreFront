import { ReviewInputSchema } from '@storefront/contracts';
import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requireAuth } from '../auth/auth.guards';
import * as controller from './reviews.controller';
import { ProductIdParamsSchema } from './reviews.schemas';

export function reviewsRoutes(): Router {
  const router = Router();
  router.get('/product/:productId', validate({ params: ProductIdParamsSchema }), handler(controller.listForProduct));
  router.post('/', requireAuth, validate({ body: ReviewInputSchema }), handler(controller.submit));
  return router;
}
