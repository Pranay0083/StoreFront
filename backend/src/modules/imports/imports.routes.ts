import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { requirePermission } from '../auth/auth.guards';
import * as controller from './imports.controller';

export function importsRoutes(): Router {
  const router = Router();
  router.use(requirePermission('catalog:write'));
  router.get('/', handler(controller.list));
  router.post('/', handler(controller.upload));
  router.get('/:id', handler(controller.get));
  router.get('/:id/errors.csv', handler(controller.errors));
  return router;
}
