import type { CreateOrderInput, RefundRequestInput } from '@storefront/contracts';
import type { Response } from 'express';
import type { AuthedReq, IdParams } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as orders from './orders.service';

const log = moduleLogger('orders.http');

export const create = async (req: AuthedReq<CreateOrderInput>, res: Response) => {
  log.debug({ userId: req.user.id, lines: req.body.items.length }, 'HTTP POST /orders: request received');
  const order = await orders.create(req.body, req.user);
  log.debug({ orderId: order.id }, 'HTTP POST /orders: responding 201');
  res.status(201).json(order);
};

export const listMine = async (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP GET /orders: request received');
  res.json(await orders.listForUser(req.user.id));
};

export const getById = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, orderId: req.params.id }, 'HTTP GET /orders/:id: request received');
  res.json(await orders.getVisibleTo(req.params.id, req.user));
};

export const cancel = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, orderId: req.params.id }, 'HTTP POST /orders/:id/cancel: request received');
  res.json(await orders.cancel(req.params.id, req.user));
};

export const requestRefund = async (req: AuthedReq<RefundRequestInput, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, orderId: req.params.id }, 'HTTP POST /orders/:id/refund: request received');
  res.json(await orders.requestRefund(req.params.id, req.user, req.body));
};
