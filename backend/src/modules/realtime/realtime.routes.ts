import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requireAuth } from '../auth/auth.guards';
import * as controller from './realtime.controller';
import { StreamQuerySchema } from './realtime.controller';

export function realtimeRoutes(): Router {
  const router = Router();
  router.get('/stream', requireAuth, validate({ query: StreamQuerySchema }), handler(controller.stream));
  return router;
}
