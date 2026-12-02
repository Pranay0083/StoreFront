import type { Request, Response } from 'express';
import type { Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as inventory from './inventory.service';

const log = moduleLogger('inventory.http');

export const reconcile = async (_req: Request, res: Response) => {
  log.debug('HTTP GET /admin/inventory/reconcile: request received');
  const report = await inventory.reconcile();
  log.debug({ ok: report.ok, variantsChecked: report.variantsChecked }, 'HTTP GET /admin/inventory/reconcile: responding');
  res.json(report);
};

export const movements = async (req: Req<unknown, { productId?: string; orderId?: string; limit: number }>, res: Response) => {
  const { limit, ...filter } = req.query;
  log.debug({ ...filter, limit }, 'HTTP GET /admin/inventory/movements: request received');
  res.json(await inventory.movements(filter, limit));
};
