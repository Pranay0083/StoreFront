import { formatINR } from '@storefront/contracts';
import { z } from 'zod';
import { moduleLogger } from '../../../core/logger';
import * as users from '../../auth/user.repository';
import type { Order } from '../../orders/order.aggregate';
import * as orders from '../../orders/orders.service';
import { defineTool, type ToolContext, type ToolResult } from './agent-tool';

const log = moduleLogger('agent.tools.orders');

const orderSummary = (order: Order) => {
  const o = order.snapshot();
  return {
    orderNumber: o.orderNumber,
    status: o.status,
    total: formatINR(o.total),
    placedAt: o.createdAt,
    items: o.items.map(i => ({ title: i.title, slug: i.slug, size: i.size, qty: i.qty, price: formatINR(i.price) })),
    timeline: o.statusHistory.map(h => ({ to: h.to, at: h.at, note: h.note })),
  };
};

const StatusSchema = z.object({
  orderNumber: z.string().max(40).optional().describe('Order number like SF-1234'),
  email: z.string().max(200).optional().describe('Account email; only needed when the customer is not signed in'),
});

export const getOrderStatus = defineTool({
  name: 'get_order_status',
  title: 'Get order status',
  description:
    'Look up the status and timeline of an order. Signed-in customers need only the order number (or none for their latest order); guests need the order number and the account email.',
  // Chat only: over MCP any script could try order numbers and emails against it.
  channels: ['widget'],
  schema: StatusSchema,
  async execute(args: z.infer<typeof StatusSchema>, ctx: ToolContext): Promise<ToolResult> {
    if (ctx.user) {
      log.debug({ userId: ctx.user.id, orderNumber: args.orderNumber ?? null }, 'Order status: looking up the signed-in customer’s order');
      const order = await orders.findForCustomer(ctx.user.id, args.orderNumber);
      if (!order) return { error: args.orderNumber ? 'No order found matching those details.' : 'No orders found for your account.' };
      return { order: orderSummary(order) };
    }
    if (!args.orderNumber || !args.email) return { error: 'orderNumber and email are required to look up an order.' };
    log.debug({ orderNumber: args.orderNumber }, 'Order status: guest lookup by order number and account email');
    const user = await users.findProfileByEmail(args.email);
    const order = user ? await orders.findForCustomer(user.id, args.orderNumber) : null;
    if (!order) return { error: 'No order found matching that order number and email.' };
    return { order: orderSummary(order) };
  },
});

export const getMyOrders = defineTool({
  name: 'get_my_orders',
  title: 'My recent orders',
  description: "List the signed-in customer's 5 most recent orders with statuses.",
  schema: z.object({}),
  access: 'customer',
  channels: ['widget'],
  async execute(_args: unknown, ctx: ToolContext): Promise<ToolResult> {
    const recent = await orders.listForUser(ctx.user!.id, 5);
    return { count: recent.length, orders: recent.map(orderSummary) };
  },
});
