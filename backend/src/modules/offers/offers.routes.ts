import { IdParamsSchema } from '@storefront/contracts';
import { Router, type Request, type Response } from 'express';
import { handler } from '../../core/http/handler';
import type { IdParams, Req } from '../../core/http/types';
import { validate } from '../../core/http/validate';
import type { OffersService } from './offers.service';

export class OffersController {
  constructor(private readonly offers: Pick<OffersService, 'live' | 'bundlesForProduct'>) {}

  live = async (_req: Request, res: Response) => {
    res.json(await this.offers.live());
  };

  bundles = async (req: Req<unknown, unknown, IdParams>, res: Response) => {
    res.json({ productId: req.params.id, offers: await this.offers.bundlesForProduct(req.params.id) });
  };
}

/** Public, read-only: what the storefront advertises right now. */
export function offersRoutes(controller: OffersController): Router {
  const router = Router();
  router.get('/', handler(controller.live));
  return router;
}

/** Public, read-only: the bundles a product page advertises (mounted under /pricing, where the storefront reads them). */
export function productBundlesRoutes(controller: OffersController): Router {
  const router = Router();
  router.get('/products/:id/bundles', validate({ params: IdParamsSchema }), handler(controller.bundles));
  return router;
}
