import { ChatSchema, IdParamsSchema } from '@storefront/contracts';
import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { optionalAuth, requireAuth, requirePermission } from '../auth/auth.guards';
import * as controller from './agent.controller';
import { HistoryQuerySchema, UsageQuerySchema } from './agent.schemas';

export function agentRoutes(): Router {
  const router = Router();
  router.post('/chat', optionalAuth, validate({ body: ChatSchema }), handler(controller.chat));
  router.post('/chat/stream', optionalAuth, validate({ body: ChatSchema }), handler(controller.stream));
  router.get('/history', validate({ query: HistoryQuerySchema }), handler(controller.history));
  router.post('/actions/:id/confirm', requireAuth, validate({ params: IdParamsSchema }), handler(controller.confirm));
  router.post('/actions/:id/decline', requireAuth, validate({ params: IdParamsSchema }), handler(controller.decline));
  return router;
}

export function adminAgentRoutes(): Router {
  const router = Router();
  router.get('/usage', requirePermission('chats:read'), validate({ query: UsageQuerySchema }), handler(controller.usageSummary));
  return router;
}
