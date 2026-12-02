import type { BulkTransitionInput, OrderStatus, RefundRequestInput } from '@storefront/contracts';
import type { Request, Response } from 'express';
import { annotateAudit } from '../../core/http/audit-annotation';
import type { AuthedReq, IdParams, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as admin from './admin.service';

const log = moduleLogger('admin.http');

export const stats = async (_req: Request, res: Response) => {
  log.debug('HTTP GET /admin/stats: request received');
  res.json(await admin.stats());
};

export const revenueByDay = async (req: Req<unknown, { days: number }>, res: Response) => {
  log.debug({ days: req.query.days }, 'HTTP GET /admin/revenue-by-day: request received');
  res.json(await admin.revenueByDay(req.query.days));
};

export const funnel = async (_req: Request, res: Response) => {
  log.debug('HTTP GET /admin/funnel: request received');
  res.json(await admin.funnel());
};

export const topProducts = async (_req: Request, res: Response) => {
  log.debug('HTTP GET /admin/top-products: request received');
  res.json(await admin.topProducts());
};

export const lowStock = async (req: Req<unknown, { threshold?: number }>, res: Response) => {
  log.debug({ threshold: req.query.threshold ?? null }, 'HTTP GET /admin/low-stock: request received');
  res.json(await admin.lowStock(req.query.threshold));
};

export const orders = async (req: Req<unknown, { status?: OrderStatus; page: number }>, res: Response) => {
  log.debug({ status: req.query.status ?? 'all', page: req.query.page }, 'HTTP GET /admin/orders: request received');
  res.json(await admin.listOrders(req.query.status, req.query.page));
};

export const bulkTransition = async (req: AuthedReq<BulkTransitionInput>, res: Response) => {
  log.debug(
    { adminId: req.user.id, orders: req.body.ids.length, to: req.body.to },
    'HTTP POST /admin/orders/bulk-transition: request received',
  );
  res.json(await admin.bulkTransition(req.body.ids, req.body.to, req.user.id));
};

export const refundOrder = async (req: AuthedReq<RefundRequestInput, unknown, IdParams>, res: Response) => {
  log.debug({ adminId: req.user.id, orderId: req.params.id }, 'HTTP POST /admin/orders/:id/refund: request received');
  const order = await admin.refundOrder(req.params.id, req.body, req.user.id);
  annotateAudit(res, {
    targets: [order.id],
    changes: { refund: order.openRefund ? { amount: order.openRefund.amount, lines: order.openRefund.lines } : null },
  });
  res.json(order);
};

export const conversations = async (_req: Request, res: Response) => {
  log.debug('HTTP GET /admin/conversations: request received');
  res.json(await admin.listConversations());
};
