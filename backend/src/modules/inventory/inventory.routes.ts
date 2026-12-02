import { ObjectIdSchema } from '@storefront/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requirePermission } from '../auth/auth.guards';
import * as controller from './inventory.controller';

const MovementsQuerySchema = z.object({
  productId: ObjectIdSchema.optional(),
  orderId: ObjectIdSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .catch(100)
    .transform(n => Math.min(500, n)),
});

export function inventoryRoutes(): Router {
  const router = Router();
  router.use(requirePermission('catalog:write'));
  router.get('/reconcile', handler(controller.reconcile));
  router.get('/movements', validate({ query: MovementsQuerySchema }), handler(controller.movements));
  return router;
}
