import { Router, type RequestHandler } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requireAuth } from '../auth/auth.guards';
import * as controller from './payments.controller';
import { OrderIdBodySchema, VerifyPaymentSchema } from './payments.schemas';

/** `idempotent` is the Idempotency-Key middleware, built from the shared store at startup. */
export function paymentsRoutes(idempotent: RequestHandler): Router {
  const router = Router();
  router.get('/config', handler(controller.publicConfig));
  router.post('/create', requireAuth, validate({ body: OrderIdBodySchema }), idempotent, handler(controller.create));
  router.post('/verify', requireAuth, validate({ body: VerifyPaymentSchema }), handler(controller.verify));
  router.post('/demo-confirm', requireAuth, validate({ body: OrderIdBodySchema }), idempotent, handler(controller.demoConfirm));
  router.post('/webhook', handler(controller.webhook));
  return router;
}
