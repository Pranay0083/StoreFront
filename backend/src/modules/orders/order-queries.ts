import { isObjectId, REVENUE_STATUSES, type DayRevenue, type OrderStatus, type Paise, type TopProduct } from '@storefront/contracts';
import type { FilterQuery, Types } from 'mongoose';
import { OrderModel, type OrderRecord } from './order.model';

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

/**
 * What other modules may ask about orders (purchase checks, notifications, recommendations, back-office
 * reports); they never read the orders collection themselves. Changes go through OrdersService.
 */
export class OrderQueries {
  async hasReceived(userId: string, productId: string): Promise<boolean> {
    return (await OrderModel.exists({ userId, status: { $in: RECEIVED_STATUSES }, 'items.productId': productId })) !== null;
  }

  completedOrderCount(userId: string): Promise<number> {
    if (!isObjectId(userId)) return Promise.resolve(0);
    return OrderModel.countDocuments({ userId, status: { $in: COMPLETED_STATUSES } });
  }

  async notificationView(orderId: string): Promise<OrderNotificationView | null> {
    const order = await OrderModel.findById(orderId, {
      orderNumber: 1,
      userId: 1,
      total: 1,
      items: 1,
      'address.phone': 1,
    }).lean<OrderRecord>();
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
  async orderNumbers(ids: readonly string[]): Promise<Map<string, string>> {
    const rows = await OrderModel.find({ _id: { $in: ids.filter(isObjectId) } }, { orderNumber: 1 }).lean<
      Array<Pick<OrderRecord, '_id' | 'orderNumber'>>
    >();
    return new Map(rows.map(r => [String(r._id), r.orderNumber]));
  }

  async page(filter: { status?: OrderStatus }, page: number, limit: number): Promise<{ orders: OrderRecord[]; total: number }> {
    const query: FilterQuery<OrderRecord> = filter.status ? { status: filter.status } : {};
    const [orders, total] = await Promise.all([
      OrderModel.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<OrderRecord[]>(),
      OrderModel.countDocuments(query),
    ]);
    return { orders, total };
  }

  async revenueSummary(): Promise<RevenueSummary> {
    const [row] = await OrderModel.aggregate<RevenueSummary>([
      { $match: { status: { $in: REVENUE_STATUSES } } },
      { $group: { _id: null, revenue: { $sum: NET_TOTAL }, orders: { $sum: 1 }, avg: { $avg: NET_TOTAL } } },
    ]);
    return row ?? { revenue: 0, orders: 0, avg: 0 };
  }

  revenueByDay(since: Date): Promise<DayRevenue[]> {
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

  async countByStatus(): Promise<Partial<Record<OrderStatus, number>>> {
    const rows = await OrderModel.aggregate<{ _id: OrderStatus; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
    return Object.fromEntries(rows.map(r => [r._id, r.count]));
  }

  /** When the longest-waiting order in this status was paid (or placed, if it never was). */
  async oldestWaitingSince(status: OrderStatus): Promise<Date | undefined> {
    const order = await OrderModel.findOne({ status }, { paidAt: 1, createdAt: 1 })
      .sort({ paidAt: 1, createdAt: 1 })
      .lean<Pick<OrderRecord, 'paidAt' | 'createdAt'>>();
    return order ? (order.paidAt ?? order.createdAt) : undefined;
  }

  topProducts(limit = 6): Promise<TopProduct[]> {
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
  async *paidBaskets(since: Date): AsyncGenerator<string[]> {
    const cursor = OrderModel.find({ status: { $in: REVENUE_STATUSES }, paidAt: { $gte: since } }, { 'items.productId': 1 })
      .lean<Array<Pick<OrderRecord, 'items'>>>()
      .cursor();
    for await (const order of cursor) yield order.items.map(i => String(i.productId));
  }

  /** Product ids by units sold across paid orders, best first. */
  async bestSellingProductIds(limit: number): Promise<string[]> {
    const rows = await OrderModel.aggregate<{ _id: Types.ObjectId }>([
      { $match: { status: { $in: REVENUE_STATUSES } } },
      { $unwind: '$items' },
      { $group: { _id: '$items.productId', units: { $sum: '$items.qty' } } },
      { $sort: { units: -1 } },
      { $limit: limit },
    ]);
    return rows.map(r => String(r._id));
  }
}
