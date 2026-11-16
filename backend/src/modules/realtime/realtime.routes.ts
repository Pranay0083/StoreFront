import { REALTIME_STREAMS, type OrderStatus, type Permission, type RealtimeStream } from '@storefront/contracts';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { ForbiddenError } from '../../core/errors';
import type { EventBus } from '../../core/events/event-bus';
import { handler } from '../../core/http/handler';
import type { AuthedReq, AuthUser } from '../../core/http/types';
import { validate } from '../../core/http/validate';
import type { AuthGuards } from '../auth/auth.guards';
import type { RealtimeHub } from './realtime.hub';

const userOrdersChannel = (userId: string) => `orders:user:${userId}`;
const ADMIN_ORDERS_CHANNEL = 'admin:orders';
const STOCK_CHANNEL = 'admin:stock';

/** Each stream a client may ask for: who may open it and the hub channel it reads. */
const STREAMS: Record<RealtimeStream, { permission?: Permission; channel: (user: AuthUser) => string }> = {
  orders: { channel: user => userOrdersChannel(user.id) },
  'admin-orders': { permission: 'orders:read', channel: () => ADMIN_ORDERS_CHANNEL },
  stock: { permission: 'catalog:write', channel: () => STOCK_CHANNEL },
};

const StreamQuerySchema = z.object({
  channels: z
    .string()
    .default('orders')
    .transform(v => [...new Set(v.split(',').map(s => s.trim()))])
    .pipe(z.array(z.enum(REALTIME_STREAMS)).min(1)),
  lastEventId: z.string().max(40).optional(),
});
type StreamQuery = z.infer<typeof StreamQuerySchema>;

export class RealtimeController {
  constructor(private readonly hub: RealtimeHub) {}

  stream = async (req: AuthedReq<unknown, StreamQuery>, res: Response) => {
    const channels = req.query.channels.map(name => {
      const { permission, channel } = STREAMS[name];
      if (permission && !req.user.permissions.includes(permission)) throw new ForbiddenError(`Missing permission: ${permission}`);
      return channel(req.user);
    });
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const lastEventId = (req as Request).header('last-event-id') ?? req.query.lastEventId;
    const detach = await this.hub.attach({ write: chunk => res.write(chunk), end: () => res.end() }, channels, lastEventId);
    req.on('close', detach);
  };
}

export function realtimeRoutes(controller: RealtimeController, guards: AuthGuards): Router {
  const router = Router();
  router.get('/stream', guards.requireAuth, validate({ query: StreamQuerySchema }), handler(controller.stream));
  return router;
}

/** Translates committed domain events into realtime messages for the order and stock channels. */
export function registerRealtimeHandlers(eventBus: EventBus, hub: RealtimeHub): void {
  type OrderRef = { orderId: string; orderNumber: string; userId: string };
  const toCustomer = (p: OrderRef, to: OrderStatus) =>
    hub.publish(userOrdersChannel(p.userId), 'order.status', { orderId: p.orderId, orderNumber: p.orderNumber, status: to });
  /** Staff see every status change except the creation itself, which reaches them as `order.placed`. */
  const status = async (p: OrderRef, to: OrderStatus) => {
    await Promise.all([
      toCustomer(p, to),
      hub.publish(ADMIN_ORDERS_CHANNEL, 'order.status', { orderId: p.orderId, orderNumber: p.orderNumber, status: to }),
    ]);
  };
  eventBus
    .subscribe('OrderPlaced', 'realtime.order-placed', async ({ payload: p }) => {
      await hub.publish(ADMIN_ORDERS_CHANNEL, 'order.placed', { orderId: p.orderId, orderNumber: p.orderNumber, total: p.total });
      await toCustomer(p, 'created');
    })
    .subscribe('OrderPaid', 'realtime.order-paid', async ({ payload: p }) => {
      await hub.publish(ADMIN_ORDERS_CHANNEL, 'order.paid', { orderId: p.orderId, orderNumber: p.orderNumber, total: p.total });
      await status(p, 'paid');
    })
    .subscribe('OrderShipped', 'realtime.order-shipped', async ({ payload }) => status(payload, 'shipped'))
    .subscribe('OrderDelivered', 'realtime.order-delivered', async ({ payload }) => status(payload, 'delivered'))
    .subscribe('OrderCancelled', 'realtime.order-cancelled', async ({ payload }) => status(payload, 'cancelled'))
    .subscribe('RefundRequested', 'realtime.refund-requested', async ({ payload }) => status(payload, 'refund_requested'))
    .subscribe('RefundCompleted', 'realtime.refund-completed', async ({ payload }) =>
      status(payload, payload.fullyRefunded ? 'refunded' : 'partially_refunded'),
    )
    .subscribe('RefundFailed', 'realtime.refund-failed', async ({ payload }) => status(payload, payload.restoredStatus))
    .subscribe('StockLow', 'realtime.stock-low', async ({ payload }) => hub.publish(STOCK_CHANNEL, 'stock.low', payload));
}
