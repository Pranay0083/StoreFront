import { Router, type RequestHandler } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requireAuth } from '../auth/auth.guards';
import * as controller from './orders.controller';
import { CreateOrderSchema, IdParamsSchema, RefundRequestSchema } from './orders.schemas';

/** `idempotent` is the Idempotency-Key middleware, built at startup from the shared idempotency store. */
export function ordersRoutes(idempotent: RequestHandler): Router {
  const router = Router();
  router.use(requireAuth);
  router.post('/', validate({ body: CreateOrderSchema }), idempotent, handler(controller.create));
  router.get('/', handler(controller.listMine));
  router.get('/:id', validate({ params: IdParamsSchema }), handler(controller.getById));
  router.post('/:id/cancel', validate({ params: IdParamsSchema }), handler(controller.cancel));
  router.post('/:id/refund', validate({ params: IdParamsSchema, body: RefundRequestSchema }), handler(controller.requestRefund));
  return router;
}
