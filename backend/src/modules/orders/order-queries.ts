import { isObjectId, REVENUE_STATUSES, type DayRevenue, type OrderStatus, type Paise, type TopProduct } from '@storefront/contracts';
import type { FilterQuery, Types } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import { OrderModel, type OrderRecord } from './order.model';

const log = moduleLogger('orders.queries');

/** Orders the customer went through with: paid for, whether or not they were refunded later. */
const COMPLETED_STATUSES: readonly OrderStatus[] = [...REVENUE_STATUSES, 'refunded'];

/** The goods reached the customer and are still theirs. */
const RECEIVED_STATUSES: readonly OrderStatus[] = ['delivered'];

/** Revenue after refunds, so partially refunded orders count only what the customer kept. */
const NET_TOTAL = { $subtract: ['$total', '$refundedAmount'] };

interface RevenueSummary {
  revenue: number;
  orders: number;
  avg: number;
}

/** What a customer notification says about an order. */
export interface OrderNotificationView {
  orderNumber: string;
  userId: string;
  total: Paise;
  items: Array<{ title: string; qty: number; size: string }>;
  phone?: string;
}

/*
 * What other modules may ask about orders (purchase checks, notifications, recommendations, back-office
 * reports); they never read the orders collection themselves. Changes go through the orders service.
 */

export async function hasReceived(userId: string, productId: string): Promise<boolean> {
  log.debug({ userId, productId }, 'DB orders.exists: checking the user has received this product');
  const received = (await OrderModel.exists({ userId, status: { $in: RECEIVED_STATUSES }, 'items.productId': productId })) !== null;
  log.debug({ userId, productId, received }, 'DB orders.exists: done');
  return received;
}

export async function completedOrderCount(userId: string): Promise<number> {
  if (!isObjectId(userId)) return 0;
  log.debug({ userId }, 'DB orders.countDocuments: counting the user’s completed orders');
  const count = await OrderModel.countDocuments({ userId, status: { $in: COMPLETED_STATUSES } });
  log.debug({ userId, count }, 'DB orders.countDocuments: done');
  return count;
}

export async function notificationView(orderId: string): Promise<OrderNotificationView | null> {
  log.debug({ orderId }, 'DB orders.findById: loading what a notification says about the order');
  const order = await OrderModel.findById(orderId, {
    orderNumber: 1,
    userId: 1,
    total: 1,
    items: 1,
    'address.phone': 1,
  }).lean<OrderRecord>();
  log.debug({ orderId, found: !!order }, 'DB orders.findById: done');
  if (!order) return null;
  return {
    orderNumber: order.orderNumber,
    userId: String(order.userId),
    total: order.total,
    items: order.items.map(i => ({ title: i.title, qty: i.qty, size: i.size })),
    ...(order.address?.phone && { phone: order.address.phone }),
  };
}

/** Order numbers by id, for the ids that exist. */
export async function orderNumbers(ids: readonly string[]): Promise<Map<string, string>> {
  log.debug({ ids: ids.length }, 'DB orders.find: loading order numbers by id');
  const rows = await OrderModel.find({ _id: { $in: ids.filter(isObjectId) } }, { orderNumber: 1 }).lean<
    Array<Pick<OrderRecord, '_id' | 'orderNumber'>>
  >();
  log.debug({ found: rows.length }, 'DB orders.find: done');
  return new Map(rows.map(r => [String(r._id), r.orderNumber]));
}

export async function page(
  filter: { status?: OrderStatus },
  pageNo: number,
  limit: number,
): Promise<{ orders: OrderRecord[]; total: number }> {
  log.debug(
    { status: filter.status ?? null, page: pageNo, limit },
    'DB orders.find + countDocuments: loading a page of orders, newest first',
  );
  const query: FilterQuery<OrderRecord> = filter.status ? { status: filter.status } : {};
  const [orders, total] = await Promise.all([
    OrderModel.find(query)
      .sort({ createdAt: -1 })
      .skip((pageNo - 1) * limit)
      .limit(limit)
      .lean<OrderRecord[]>(),
    OrderModel.countDocuments(query),
  ]);
  log.debug({ returned: orders.length, total }, 'DB orders.find + countDocuments: done');
  return { orders, total };
}

export async function revenueSummary(): Promise<RevenueSummary> {
  log.debug('DB orders.aggregate: summing net revenue across paid orders');
  const [row] = await OrderModel.aggregate<RevenueSummary>([
    { $match: { status: { $in: REVENUE_STATUSES } } },
    { $group: { _id: null, revenue: { $sum: NET_TOTAL }, orders: { $sum: 1 }, avg: { $avg: NET_TOTAL } } },
  ]);
  return row ?? { revenue: 0, orders: 0, avg: 0 };
}

export function revenueByDay(since: Date): Promise<DayRevenue[]> {
  log.debug({ since }, 'DB orders.aggregate: net revenue per day since the date');
  return OrderModel.aggregate([
    { $match: { status: { $in: REVENUE_STATUSES }, paidAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$paidAt' } },
        revenue: { $sum: NET_TOTAL },
        orders: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, date: '$_id', revenue: 1, orders: 1 } },
  ]);
}

export async function countByStatus(): Promise<Partial<Record<OrderStatus, number>>> {
  log.debug('DB orders.aggregate: counting orders per status');
  const rows = await OrderModel.aggregate<{ _id: OrderStatus; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
  return Object.fromEntries(rows.map(r => [r._id, r.count]));
}

/** When the longest-waiting order in this status was paid (or placed, if it never was). */
export async function oldestWaitingSince(status: OrderStatus): Promise<Date | undefined> {
  log.debug({ status }, 'DB orders.findOne: finding the longest-waiting order in this status');
  const order = await OrderModel.findOne({ status }, { paidAt: 1, createdAt: 1 })
    .sort({ paidAt: 1, createdAt: 1 })
    .lean<Pick<OrderRecord, 'paidAt' | 'createdAt'>>();
  return order ? (order.paidAt ?? order.createdAt) : undefined;
}

export function topProducts(limit = 6): Promise<TopProduct[]> {
  log.debug({ limit }, 'DB orders.aggregate: top products by net revenue');
  return OrderModel.aggregate<TopProduct>([
    { $match: { status: { $in: REVENUE_STATUSES } } },
    { $unwind: '$items' },
    {
      $group: {
        _id: '$items.productId',
        title: { $first: '$items.title' },
        image: { $first: '$items.image' },
        units: { $sum: { $subtract: ['$items.qty', '$items.refundedQty'] } },
        revenue: { $sum: { $subtract: ['$items.lineTotal', '$items.refundedAmount'] } },
      },
    },
    { $sort: { revenue: -1 } },
    { $limit: limit },
  ]);
}

/** The product ids in each order paid since `since` (a basket per order), streamed. */
export async function* paidBaskets(since: Date): AsyncGenerator<string[]> {
  log.debug({ since }, 'DB orders.find (cursor): streaming the baskets of paid orders');
  const cursor = OrderModel.find({ status: { $in: REVENUE_STATUSES }, paidAt: { $gte: since } }, { 'items.productId': 1 })
    .lean<Array<Pick<OrderRecord, 'items'>>>()
    .cursor();
  let baskets = 0;
  for await (const order of cursor) {
    baskets++;
    yield order.items.map(i => String(i.productId));
  }
  log.debug({ baskets }, 'DB orders.find (cursor): done');
}

/** Product ids by units sold across paid orders, best first. */
export async function bestSellingProductIds(limit: number): Promise<string[]> {
  log.debug({ limit }, 'DB orders.aggregate: best-selling product ids by units');
  const rows = await OrderModel.aggregate<{ _id: Types.ObjectId }>([
    { $match: { status: { $in: REVENUE_STATUSES } } },
    { $unwind: '$items' },
    { $group: { _id: '$items.productId', units: { $sum: '$items.qty' } } },
    { $sort: { units: -1 } },
    { $limit: limit },
  ]);
  return rows.map(r => String(r._id));
}
