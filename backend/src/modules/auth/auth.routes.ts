import { ChangePasswordSchema, IdParamsSchema, LoginSchema, RegisterSchema } from '@storefront/contracts';
import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import * as controller from './auth.controller';
import { optionalAuth, requireAuth } from './auth.guards';

export function authRoutes(): Router {
  const router = Router();
  router.get('/csrf', handler(controller.csrfToken));
  router.post('/register', validate({ body: RegisterSchema }), handler(controller.register));
  router.post('/login', validate({ body: LoginSchema }), handler(controller.login));
  router.post('/logout', handler(controller.logout));
  router.post('/logout-all', requireAuth, handler(controller.logoutAll));
  router.post('/change-password', requireAuth, validate({ body: ChangePasswordSchema }), handler(controller.changePassword));
  router.get('/me', requireAuth, handler(controller.me));
  router.get('/session', optionalAuth, handler(controller.session));
  router.post('/refresh', handler(controller.refresh));
  router.get('/sessions', requireAuth, handler(controller.sessions));
  router.delete('/sessions/:id', requireAuth, validate({ params: IdParamsSchema }), handler(controller.revokeSession));
  return router;
}
