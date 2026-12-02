import type { PromotionInput, PromotionSimulationInput, PromotionStatus, PromotionUpdate } from '@storefront/contracts';
import type { Response } from 'express';
import { BadRequestError } from '../../core/errors';
import type { AuthedReq, IdParams } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as promotions from './promotions.service';

const log = moduleLogger('pricing.promotions.http');

/** Optional optimistic-concurrency guard: `If-Match: <version>`. */
function expectedVersion(header: string | undefined): number | undefined {
  if (header === undefined) return undefined;
  const version = Number(header.replace(/"/g, ''));
  if (!Number.isInteger(version) || version < 1) throw new BadRequestError('If-Match must be a promotion version number');
  return version;
}

export const list = async (req: AuthedReq<unknown, { status?: PromotionStatus }>, res: Response) => {
  log.debug({ userId: req.user.id, status: req.query.status ?? 'any' }, 'HTTP GET /admin/promotions: request received');
  res.json(await promotions.list(req.query.status));
};

export const get = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, promotionId: req.params.id }, 'HTTP GET /admin/promotions/:id: request received');
  const promotion = await promotions.get(req.params.id);
  res.set('ETag', `"${promotion.version}"`).json(promotion);
};

export const versions = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, promotionId: req.params.id }, 'HTTP GET /admin/promotions/:id/versions: request received');
  res.json(await promotions.versions(req.params.id));
};

export const create = async (req: AuthedReq<PromotionInput>, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP POST /admin/promotions: request received');
  res.status(201).json(await promotions.create(req.body, req.user.id));
};

export const update = async (req: AuthedReq<PromotionUpdate, unknown, IdParams>, res: Response) => {
  log.debug(
    { userId: req.user.id, promotionId: req.params.id, ifMatch: req.get('If-Match') ?? null },
    'HTTP PUT /admin/promotions/:id: request received',
  );
  const promotion = await promotions.update(req.params.id, req.body, req.user.id, expectedVersion(req.get('If-Match')));
  res.set('ETag', `"${promotion.version}"`).json(promotion);
};

export const archive = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, promotionId: req.params.id }, 'HTTP DELETE /admin/promotions/:id: request received');
  res.json(await promotions.archive(req.params.id, req.user.id));
};

export const simulate = async (req: AuthedReq<PromotionSimulationInput>, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP POST /admin/promotions/simulate: request received');
  res.json(await promotions.simulate(req.body));
};
