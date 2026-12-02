import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requireAuth } from '../auth/auth.guards';
import * as controller from './cart.controller';
import { UpdateCartSchema } from './cart.schemas';

export function cartRoutes(): Router {
  const router = Router();
  router.post('/hydrate', validate({ body: UpdateCartSchema }), handler(controller.hydrate));
  router.get('/', requireAuth, handler(controller.get));
  router.put('/', requireAuth, validate({ body: UpdateCartSchema }), handler(controller.replace));
  return router;
}
