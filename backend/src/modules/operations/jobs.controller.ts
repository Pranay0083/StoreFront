import type { Response } from 'express';
import { annotateAudit } from '../../core/http/audit-annotation';
import type { AuthedReq, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import type { DeadLetterParams, DeadLetterQuery } from './jobs.schemas';
import * as jobs from './jobs.service';

const log = moduleLogger('operations.http');

export const overview = async (_req: Req, res: Response) => {
  log.debug('HTTP GET /admin/jobs: request received');
  res.json(await jobs.overview());
};

export const deadLetters = async (req: Req<unknown, DeadLetterQuery>, res: Response) => {
  log.debug({ source: req.query.source ?? 'all', limit: req.query.limit }, 'HTTP GET /admin/jobs/dead-letters: request received');
  res.json({ items: await jobs.list(req.query) });
};

export const retry = async (req: AuthedReq<unknown, unknown, DeadLetterParams>, res: Response) => {
  log.debug({ actorId: req.user.id, ...req.params }, 'HTTP POST /admin/jobs/dead-letters/:source/:id/retry: request received');
  await jobs.retry(req.params.source, req.params.id, req.user.id);
  annotateAudit(res, { targets: [req.params.id], changes: { action: 'retry', source: req.params.source } });
  res.json({ ok: true });
};

export const discard = async (req: AuthedReq<unknown, unknown, DeadLetterParams>, res: Response) => {
  log.debug({ actorId: req.user.id, ...req.params }, 'HTTP DELETE /admin/jobs/dead-letters/:source/:id: request received');
  await jobs.discard(req.params.source, req.params.id, req.user.id);
  annotateAudit(res, { targets: [req.params.id], changes: { action: 'discard', source: req.params.source } });
  res.json({ ok: true });
};
