import type { OrderStatus } from '@storefront/contracts';
import type { EventBus } from '../../core/events/event-bus';
import { moduleLogger } from '../../core/logger';
import { ADMIN_ORDERS_CHANNEL, STOCK_CHANNEL, userOrdersChannel } from './realtime.channels';
import { realtimeHub } from './realtime.hub';

const log = moduleLogger('realtime.events');

type OrderRef = { orderId: string; orderNumber: string; userId: string };

const toCustomer = (p: OrderRef, to: OrderStatus) =>
  realtimeHub().publish(userOrdersChannel(p.userId), 'order.status', { orderId: p.orderId, orderNumber: p.orderNumber, status: to });

/** Translates committed domain events into realtime messages for the order and stock channels. */
export function registerRealtimeHandlers(bus: EventBus): void {
  bus
    .subscribe('OrderPlaced', 'realtime.order-placed', async ({ payload: p }) => {
      log.debug({ orderId: p.orderId }, 'OrderPlaced: telling staff (order.placed) and the customer (status created)');
      await realtimeHub().publish(ADMIN_ORDERS_CHANNEL, 'order.placed', { orderId: p.orderId, orderNumber: p.orderNumber, total: p.total });
      await toCustomer(p, 'created');
    })
    .subscribe('OrderPaid', 'realtime.order-paid', async ({ payload: p }) => {
      log.debug({ orderId: p.orderId }, 'OrderPaid: telling staff (order.paid)');
      await realtimeHub().publish(ADMIN_ORDERS_CHANNEL, 'order.paid', { orderId: p.orderId, orderNumber: p.orderNumber, total: p.total });
    })
    /** Staff see every status change except the creation itself, which reaches them as `order.placed`. */
    .subscribe('OrderStatusChanged', 'realtime.order-status', async ({ payload: p }) => {
      log.debug({ orderId: p.orderId, to: p.to }, 'OrderStatusChanged: telling the customer and staff the new status');
      await Promise.all([
        toCustomer(p, p.to),
        realtimeHub().publish(ADMIN_ORDERS_CHANNEL, 'order.status', { orderId: p.orderId, orderNumber: p.orderNumber, status: p.to }),
      ]);
    })
    .subscribe('StockLow', 'realtime.stock-low', async ({ payload }) => {
      log.debug(
        { productId: payload.productId, size: payload.size, stock: payload.stock },
        'StockLow: telling staff watching stock (stock.low)',
      );
      await realtimeHub().publish(STOCK_CHANNEL, 'stock.low', payload);
    });
}
