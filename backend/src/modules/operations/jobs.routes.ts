import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requirePermission } from '../auth/auth.guards';
import * as controller from './jobs.controller';
import { DeadLetterParamsSchema, DeadLetterQuerySchema } from './jobs.schemas';

export function jobsAdminRoutes(): Router {
  const router = Router();
  router.use(requirePermission('jobs:manage'));
  router.get('/', handler(controller.overview));
  router.get('/dead-letters', validate({ query: DeadLetterQuerySchema }), handler(controller.deadLetters));
  router.post('/dead-letters/:source/:id/retry', validate({ params: DeadLetterParamsSchema }), handler(controller.retry));
  router.delete('/dead-letters/:source/:id', validate({ params: DeadLetterParamsSchema }), handler(controller.discard));
  return router;
}
