import type { ReviewInput } from '@storefront/contracts';
import type { Response } from 'express';
import type { AuthedReq, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as reviews from './reviews.service';

const log = moduleLogger('reviews.http');

export const listForProduct = async (req: Req<unknown, unknown, { productId: string }>, res: Response) => {
  log.debug({ productId: req.params.productId }, 'HTTP GET /reviews/product/:productId: request received');
  res.json(await reviews.listForProduct(req.params.productId));
};

export const submit = async (req: AuthedReq<ReviewInput>, res: Response) => {
  log.debug({ userId: req.user.id, productId: req.body.productId }, 'HTTP POST /reviews: request received');
  const result = await reviews.submit(req.body, req.user);
  log.debug({ productId: req.body.productId, numReviews: result.numReviews }, 'HTTP POST /reviews: responding 201');
  res.status(201).json({ ok: true, ...result });
};
