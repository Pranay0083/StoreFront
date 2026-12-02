import type { Response } from 'express';
import { annotateAudit } from '../../core/http/audit-annotation';
import type { AuthedReq, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as recommendations from './recommendations.service';

const log = moduleLogger('recommendations.http');

export const forProduct = async (req: Req<unknown, { limit: number }, { id: string }>, res: Response) => {
  log.debug({ productId: req.params.id, limit: req.query.limit }, 'HTTP GET /products/:id/recommendations: request received');
  res.set('Cache-Control', 'public, max-age=300');
  res.json(await recommendations.forProduct(req.params.id, req.query.limit));
};

export const rebuild = async (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP POST /admin/recommendations/rebuild: request received');
  await recommendations.requestRebuild();
  annotateAudit(res, { targets: ['recommendations'], changes: { action: 'rebuild', by: req.user.id } });
  res.status(202).json({ queued: true });
};
