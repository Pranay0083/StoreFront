import { config } from '../../core/config/env';
import type { EventBus } from '../../core/events/event-bus';
import { moduleLogger } from '../../core/logger';
import * as users from '../auth/user.repository';
import * as orderQueries from '../orders/order-queries';
import type { OrderNotificationView } from '../orders/order-queries';
import { notify } from './notification.service';

const log = moduleLogger('notifications.events');

const orderUrl = (id: string) => `${config().FRONTEND_URL}/orders/${id}`;

/** The order and who to tell about it; null when the order or the customer's email is gone. */
async function recipient(orderId: string): Promise<{ order: OrderNotificationView; name: string; email: string } | null> {
  const order = await orderQueries.notificationView(orderId);
  if (!order) {
    log.debug({ orderId }, 'Recipient: the order no longer exists, nothing to send');
    return null;
  }
  const user = await users.findProfile(order.userId);
  if (!user?.email) {
    log.debug({ orderId, userId: order.userId }, 'Recipient: the customer has no email, nothing to send');
    return null;
  }
  return { order, name: user.name, email: user.email };
}

/** Observers that turn order lifecycle events into queued customer notifications. */
export function registerNotificationHandlers(bus: EventBus): void {
  bus.subscribe('OrderPaid', 'notifications.order-confirmation', async event => {
    log.debug({ eventId: event.id, orderId: event.payload.orderId }, 'OrderPaid: preparing the order confirmation');
    const r = await recipient(event.payload.orderId);
    if (!r) return;
    await notify({
      key: `order-confirmation:${event.payload.orderId}`,
      template: 'orderConfirmation',
      data: {
        name: r.name,
        orderNumber: r.order.orderNumber,
        total: r.order.total,
        items: r.order.items,
        orderUrl: orderUrl(event.payload.orderId),
      },
      to: { email: r.email },
    });
  });

  bus.subscribe('OrderShipped', 'notifications.order-shipped', async event => {
    log.debug({ eventId: event.id, orderId: event.payload.orderId }, 'OrderShipped: preparing the shipping email and SMS');
    const r = await recipient(event.payload.orderId);
    if (!r) return;
    await notify({
      key: `order-shipped:${event.payload.orderId}`,
      template: 'orderShipped',
      data: {
        name: r.name,
        orderNumber: r.order.orderNumber,
        orderUrl: orderUrl(event.payload.orderId),
        ...(event.payload.note && { note: event.payload.note }),
      },
      to: { email: r.email, ...(r.order.phone && { phone: r.order.phone }) },
      channels: ['email', 'sms'],
    });
  });

  bus.subscribe('OrderDelivered', 'notifications.order-delivered', async event => {
    log.debug({ eventId: event.id, orderId: event.payload.orderId }, 'OrderDelivered: preparing the delivery email');
    const r = await recipient(event.payload.orderId);
    if (!r) return;
    await notify({
      key: `order-delivered:${event.payload.orderId}`,
      template: 'orderDelivered',
      data: { name: r.name, orderNumber: r.order.orderNumber, orderUrl: orderUrl(event.payload.orderId) },
      to: { email: r.email },
    });
  });

  bus.subscribe('RefundCompleted', 'notifications.refund-completed', async event => {
    log.debug({ eventId: event.id, orderId: event.payload.orderId }, 'RefundCompleted: preparing the refund email');
    const r = await recipient(event.payload.orderId);
    if (!r) return;
    await notify({
      key: `refund-completed:${event.payload.orderId}`,
      template: 'refundCompleted',
      data: { name: r.name, orderNumber: r.order.orderNumber, amount: event.payload.amount, orderUrl: orderUrl(event.payload.orderId) },
      to: { email: r.email },
    });
  });
}
