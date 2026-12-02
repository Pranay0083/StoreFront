import { staffActor } from '@storefront/contracts';
import type { Response } from 'express';
import { annotateAudit } from '../../core/http/audit-annotation';
import type { AuthedReq, IdParams } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as imports from './imports.service';

const log = moduleLogger('imports.http');

export const upload = async (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP POST /admin/imports: request received');
  const result = await imports.upload(req, staffActor(req.user.id));
  annotateAudit(res, {
    targets: [result.import.id],
    changes: { action: 'import', filename: result.import.filename, duplicate: result.duplicate },
  });
  log.debug({ importId: result.import.id, duplicate: result.duplicate }, 'HTTP POST /admin/imports: responding');
  res.status(result.duplicate ? 200 : 202).json(result);
};

export const list = async (_req: AuthedReq, res: Response) => {
  log.debug('HTTP GET /admin/imports: request received');
  res.json(await imports.list());
};

export const get = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ importId: req.params.id }, 'HTTP GET /admin/imports/:id: request received');
  res.json(await imports.get(req.params.id));
};

export const errors = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ importId: req.params.id }, 'HTTP GET /admin/imports/:id/errors.csv: request received');
  const report = await imports.errorReport(req.params.id);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${report.filename.replace(/"/g, '')}"`,
  });
  res.send(report.csv);
};
