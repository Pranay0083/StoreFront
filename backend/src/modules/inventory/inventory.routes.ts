import { ObjectIdSchema } from '@storefront/contracts';
import { Router } from 'express';
import { z } from 'zod';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import type { AuthGuards } from '../auth/auth.guards';
import type { InventoryController } from './inventory.controller';

export const MovementsQuerySchema = z.object({
  productId: ObjectIdSchema.optional(),
  orderId: ObjectIdSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .catch(100)
    .transform(n => Math.min(500, n)),
});

export function inventoryRoutes(controller: InventoryController, guards: AuthGuards): Router {
  const router = Router();
  router.use(guards.requirePermission('catalog:write'));
  router.get('/reconcile', handler(controller.reconcile));
  router.get('/movements', validate({ query: MovementsQuerySchema }), handler(controller.movements));
  return router;
}
