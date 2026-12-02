import type { CartResponse, UpdateCartInput } from '@storefront/contracts';
import type { Response } from 'express';
import type { AuthedReq, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as cart from './cart.service';

const log = moduleLogger('cart.http');

export const get = async (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP GET /cart: request received');
  const body: CartResponse = { items: await cart.getItems(req.user.id) };
  res.json(body);
};

export const replace = async (req: AuthedReq<UpdateCartInput>, res: Response) => {
  log.debug({ userId: req.user.id, lines: req.body.items.length }, 'HTTP PUT /cart: request received');
  const body: CartResponse = { items: await cart.replaceItems(req.user.id, req.body.items) };
  res.json(body);
};

/** Prices a guest's locally stored cart without persisting it. */
export const hydrate = async (req: Req<UpdateCartInput>, res: Response) => {
  log.debug({ lines: req.body.items.length }, 'HTTP POST /cart/hydrate: pricing a guest bag');
  const body: CartResponse = { items: await cart.hydrate(cart.normalize(req.body.items)) };
  res.json(body);
};
