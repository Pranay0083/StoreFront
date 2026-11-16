import type { FilterQuery } from 'mongoose';
import { ConflictError } from '../../core/errors';
import type { Session } from '../../core/persistence/transaction';
import { Order, type OrderProps } from './order.aggregate';
import { OrderModel, type OrderRecord } from './order.model';

class OrderConcurrencyError extends ConflictError {
  constructor(orderId: string) {
    super(`Order ${orderId} was modified concurrently, please retry`);
  }
}

const compact = <T extends object>(obj: T): T => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;

const OPTIONAL_STATE_FIELDS = ['paidAt', 'deliveredAt', 'reservedUntil'] as const;

function toOrderProps(r: OrderRecord): OrderProps {
  return compact({
    id: String(r._id),
    orderNumber: r.orderNumber,
    userId: String(r.userId),
    items: r.items.map(i =>
      compact({
        productId: String(i.productId),
        title: i.title,
        image: i.image,
        price: i.price,
        size: i.size,
        qty: i.qty,
        slug: i.slug,
        markdownPerUnit: i.markdownPerUnit,
        discounts: i.discounts.map(d => ({ promotionId: d.promotionId, amount: d.amount })),
        lineTotal: i.lineTotal,
        refundedQty: i.refundedQty,
        refundedAmount: i.refundedAmount,
      }),
    ),
    address: r.address,
    subtotal: r.subtotal,
    shipping: r.shipping,
    discount: r.discount,
    couponCode: r.couponCode ?? undefined,
    total: r.total,
    pricing: r.pricing ?? undefined,
    status: r.status,
    statusHistory: r.statusHistory.map(e => ({ from: e.from ?? null, to: e.to, by: e.by, note: e.note ?? '', at: e.at })),
    payment: compact({
      provider: r.payment.provider ?? undefined,
      gatewayOrderId: r.payment.gatewayOrderId ?? undefined,
      gatewayPaymentId: r.payment.gatewayPaymentId ?? undefined,
      status: r.payment.status === 'captured' ? ('captured' as const) : ('pending' as const),
      capturedAt: r.payment.capturedAt ?? undefined,
    }),
    refunds: r.refunds.map(f => compact({ ...f, lines: f.lines.map(l => ({ ...l })) })),
    refundedAmount: r.refundedAmount,
    paidAt: r.paidAt ?? undefined,
    deliveredAt: r.deliveredAt ?? undefined,
    reservedUntil: r.reservedUntil ?? undefined,
    version: r.version ?? 0,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });
}

export class OrderRepository {
  async insert(order: Order, session?: Session): Promise<void> {
    const { id, ...rest } = order.snapshot();
    await OrderModel.create([{ _id: id, ...rest }], { session });
  }

  load(id: string, session?: Session): Promise<Order | null> {
    return this.loadOne({ _id: id }, session);
  }

  loadByGatewayOrderId(gatewayOrderId: string, session?: Session): Promise<Order | null> {
    return this.loadOne({ 'payment.gatewayOrderId': gatewayOrderId }, session);
  }

  loadByGatewayRefundId(gatewayRefundId: string, session?: Session): Promise<Order | null> {
    return this.loadOne({ 'refunds.gatewayRefundId': gatewayRefundId }, session);
  }

  loadByPaymentId(paymentId: string, session?: Session): Promise<Order | null> {
    return this.loadOne({ 'payment.gatewayPaymentId': paymentId }, session);
  }

  /** Persists the aggregate only if nobody else changed it since it was loaded (optimistic concurrency). */
  async save(order: Order, session?: Session): Promise<void> {
    const p = order.snapshot();
    const set: Record<string, unknown> = {
      status: p.status,
      statusHistory: p.statusHistory,
      payment: compact({ ...p.payment }),
      items: p.items,
      refunds: p.refunds.map(r => compact({ ...r })),
      refundedAmount: p.refundedAmount,
    };
    const unset: Record<string, 1> = {};
    for (const key of OPTIONAL_STATE_FIELDS) {
      if (p[key] === undefined) unset[key] = 1;
      else set[key] = p[key];
    }
    const res = await OrderModel.updateOne(
      { _id: p.id, version: p.version === 0 ? { $in: [0, null] } : p.version },
      { $set: set, ...(Object.keys(unset).length && { $unset: unset }), $inc: { version: 1 } },
      { session },
    );
    if (res.matchedCount === 0) throw new OrderConcurrencyError(p.id);
    order.markPersisted();
  }

  private async loadOne(filter: FilterQuery<OrderRecord>, session?: Session): Promise<Order | null> {
    const record = await OrderModel.findOne(filter)
      .session(session ?? null)
      .lean<OrderRecord>();
    return record ? Order.rehydrate(toOrderProps(record)) : null;
  }

  /** A customer's own order by its number, as customers type it (any case). */
  loadByNumber(orderNumber: string, userId: string): Promise<Order | null> {
    return this.loadOne({ orderNumber: orderNumber.toUpperCase(), userId });
  }

  /** A customer's orders, newest first. */
  async loadForUser(userId: string, limit = 50): Promise<Order[]> {
    const records = await OrderModel.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean<OrderRecord[]>();
    return records.map(r => Order.rehydrate(toOrderProps(r)));
  }
}
