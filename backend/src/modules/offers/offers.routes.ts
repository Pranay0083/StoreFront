import { IdParamsSchema } from '@storefront/contracts';
import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import * as controller from './offers.controller';

/** Public, read-only: what the storefront advertises right now. */
export function offersRoutes(): Router {
  const router = Router();
  router.get('/', handler(controller.live));
  return router;
}

/** Public, read-only: the bundles a product page advertises (mounted under /pricing, where the storefront reads them). */
export function productBundlesRoutes(): Router {
  const router = Router();
  router.get('/products/:id/bundles', validate({ params: IdParamsSchema }), handler(controller.bundles));
  return router;
}
