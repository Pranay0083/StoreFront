import type { FilterQuery } from 'mongoose';
import { ConflictError } from '../../core/errors';
import { moduleLogger } from '../../core/logger';
import type { Session } from '../../core/persistence/transaction';
import { Order, type OrderProps } from './order.aggregate';
import { OrderModel, type OrderRecord } from './order.model';

class OrderConcurrencyError extends ConflictError {
  constructor(orderId: string) {
    super(`Order ${orderId} was modified concurrently, please retry`);
  }
}

const log = moduleLogger('orders.db');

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

export async function insert(order: Order, session?: Session): Promise<void> {
  const { id, ...rest } = order.snapshot();
  log.debug({ orderId: id, orderNumber: rest.orderNumber, lines: rest.items.length }, 'DB orders.create: inserting the new order');
  await OrderModel.create([{ _id: id, ...rest }], { session });
  log.debug({ orderId: id }, 'DB orders.create: done');
}

export function load(id: string, session?: Session): Promise<Order | null> {
  return loadOne('id', { _id: id }, session);
}

export function loadByGatewayOrderId(gatewayOrderId: string, session?: Session): Promise<Order | null> {
  return loadOne('gateway order id', { 'payment.gatewayOrderId': gatewayOrderId }, session);
}

export function loadByGatewayRefundId(gatewayRefundId: string, session?: Session): Promise<Order | null> {
  return loadOne('gateway refund id', { 'refunds.gatewayRefundId': gatewayRefundId }, session);
}

export function loadByPaymentId(paymentId: string, session?: Session): Promise<Order | null> {
  return loadOne('gateway payment id', { 'payment.gatewayPaymentId': paymentId }, session);
}

/** Persists the aggregate only if nobody else changed it since it was loaded (optimistic concurrency). */
export async function save(order: Order, session?: Session): Promise<void> {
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
  log.debug(
    { orderId: p.id, status: p.status, version: p.version },
    'DB orders.updateOne: saving the order if it is still at this version',
  );
  const res = await OrderModel.updateOne(
    { _id: p.id, version: p.version === 0 ? { $in: [0, null] } : p.version },
    { $set: set, ...(Object.keys(unset).length && { $unset: unset }), $inc: { version: 1 } },
    { session },
  );
  if (res.matchedCount === 0) {
    log.debug({ orderId: p.id, version: p.version }, 'DB orders.updateOne: rejected, someone else saved the order first');
    throw new OrderConcurrencyError(p.id);
  }
  order.markPersisted();
  log.debug({ orderId: p.id, version: p.version + 1 }, 'DB orders.updateOne: done');
}

async function loadOne(by: string, filter: FilterQuery<OrderRecord>, session?: Session): Promise<Order | null> {
  log.debug({ by, inTransaction: !!session }, 'DB orders.findOne: loading the order');
  const record = await OrderModel.findOne(filter)
    .session(session ?? null)
    .lean<OrderRecord>();
  log.debug({ by, orderId: record ? String(record._id) : null, status: record?.status ?? null }, 'DB orders.findOne: done');
  return record ? Order.rehydrate(toOrderProps(record)) : null;
}

/** A customer's own order by its number, as customers type it (any case). */
export function loadByNumber(orderNumber: string, userId: string): Promise<Order | null> {
  return loadOne('order number', { orderNumber: orderNumber.toUpperCase(), userId });
}

/** A customer's orders, newest first. */
export async function loadForUser(userId: string, limit = 50): Promise<Order[]> {
  log.debug({ userId, limit }, "DB orders.find: loading the customer's orders, newest first");
  const records = await OrderModel.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean<OrderRecord[]>();
  log.debug({ userId, found: records.length }, 'DB orders.find: done');
  return records.map(r => Order.rehydrate(toOrderProps(r)));
}
