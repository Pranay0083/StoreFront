import type { Request, Response } from 'express';
import type { IdParams, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as offers from './offers.service';

const log = moduleLogger('offers.http');

export const live = async (_req: Request, res: Response) => {
  log.debug('HTTP GET /offers: request received');
  res.json(await offers.live());
};

export const bundles = async (req: Req<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ productId: req.params.id }, 'HTTP GET /pricing/products/:id/bundles: request received');
  res.json({ productId: req.params.id, offers: await offers.bundlesForProduct(req.params.id) });
};
