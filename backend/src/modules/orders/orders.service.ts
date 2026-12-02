import {
  CHECKOUT_HOLD_MINUTES,
  customerActor,
  shippingCharged,
  staffActor,
  systemActor,
  type CreateOrderInput,
  type OrderPricing,
  type OrderStatus,
  type PriceBreakdown,
  type RefundRequestInput,
} from '@storefront/contracts';
import { AppError, ForbiddenError, NotFoundError } from '../../core/errors';
import { outbox } from '../../core/events/outbox.store';
import type { AuthUser } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import { inTransaction, type Session } from '../../core/persistence/transaction';
import * as cart from '../cart/cart.service';
import * as inventory from '../inventory/inventory.service';
import * as pricing from '../pricing/pricing.service';
import { generateOrderNumber } from './order-number';
import { Order, type CapturedPayment, type RefundDetails, type RefundSubmission } from './order.aggregate';
import * as orders from './order.repository';

/*
 * Every change to an order: checkout, payment, cancellation, refunds and reservation expiry. Each
 * one loads the Order aggregate, lets it enforce the status rules, and saves it together with its
 * domain events (outbox) and any stock or promotion changes in one MongoDB transaction.
 */

const log = moduleLogger('orders');

export type OrderLocator = { orderId: string } | { gatewayOrderId: string } | { gatewayRefundId: string; paymentId?: string };

interface PaymentConfirmation {
  order: Order;
  alreadyProcessed: boolean;
}

const SWEEP_ACTOR = systemActor('reservation-expiry');

const describeLocator = (l: OrderLocator) =>
  'orderId' in l
    ? { orderId: l.orderId }
    : 'gatewayOrderId' in l
      ? { gatewayOrderId: l.gatewayOrderId }
      : { gatewayRefundId: l.gatewayRefundId };

class CodeRejectedError extends AppError {
  constructor(rejected: PriceBreakdown['rejectedCodes']) {
    super(
      400,
      rejected.map(r => `${r.code}: ${r.reason}`).join('; '),
      rejected.map(r => ({ path: `codes.${r.code}`, message: r.reason })),
      'CODE_REJECTED',
    );
  }
}

/** Turns a price breakdown into the order's lines and pricing snapshot. */
function orderPricingFrom(breakdown: PriceBreakdown, codes: readonly string[], quoteId?: string) {
  const items = breakdown.lines.map(l => ({
    productId: l.productId,
    title: l.title,
    ...(l.image && { image: l.image }),
    price: l.unitPrice,
    size: l.size,
    qty: l.qty,
    slug: l.slug,
    markdownPerUnit: l.markdownPerUnit,
    discounts: l.discounts.map(d => ({ promotionId: d.promotionId, amount: d.amount })),
    lineTotal: l.lineTotal,
  }));
  const pricing: OrderPricing = {
    ...(quoteId && { quoteId }),
    codes: [...codes],
    applied: breakdown.applied,
    stages: {
      listSubtotal: breakdown.listSubtotal,
      markdownTotal: breakdown.markdownTotal,
      bundleDiscount: breakdown.bundleDiscount,
      cartDiscount: breakdown.cartDiscount,
      codeDiscount: breakdown.codeDiscount,
      shipping: breakdown.shipping,
      shippingDiscount: breakdown.shippingDiscount,
      total: breakdown.total,
      totalSavings: breakdown.totalSavings,
    },
    optimizer: breakdown.optimizer,
    explanations: breakdown.explanations,
  };
  const linesTotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
  return {
    items,
    pricing,
    subtotal: breakdown.listSubtotal,
    discount: breakdown.listSubtotal - linesTotal,
    shipping: shippingCharged(breakdown),
  };
}

/**
 * Places an order in one transaction: price the cart with the promotion engine (verifying the
 * client's quote when one is supplied), reserve stock with guarded decrements, count promotion
 * usage and record OrderPlaced. Either all of it commits or none of it does.
 */
export async function create(input: CreateOrderInput, user: AuthUser): Promise<Order> {
  log.debug(
    { userId: user.id, lines: input.items.length, codes: input.codes, quoteId: input.quoteId ?? null },
    'Checkout: got the order from the customer',
  );
  const order = await inventory.whileAvailable(input.items, () => place(input, user.id));
  log.debug({ userId: user.id, orderId: order.id }, 'Checkout: order committed, emptying the saved bag');
  await cart.clear(user.id);
  log.info(
    { orderId: order.id, orderNumber: order.orderNumber, userId: user.id, total: order.total, promotions: order.appliedPromotionIds },
    'Order created',
  );
  return order;
}

function place(input: CreateOrderInput, userId: string): Promise<Order> {
  const bag = { items: input.items, codes: input.codes, ...(input.paymentMethod && { paymentMethod: input.paymentMethod }) };
  return inTransaction(async session => {
    log.debug(
      { userId, quoteId: input.quoteId ?? null },
      input.quoteId ? 'Checkout: verifying the client quote' : 'Checkout: pricing the bag',
    );
    const breakdown = input.quoteId ? await pricing.verifyQuote(input.quoteId, bag, { userId }) : await pricing.price(bag, { userId });
    if (breakdown.rejectedCodes.length) {
      log.debug({ userId, rejected: breakdown.rejectedCodes.map(r => r.code) }, 'Checkout: rejected, a promo code does not apply');
      throw new CodeRejectedError(breakdown.rejectedCodes);
    }
    const priced = orderPricingFrom(breakdown, bag.codes, input.quoteId);
    const reservedUntil = new Date(Date.now() + CHECKOUT_HOLD_MINUTES * 60_000);

    const placed = Order.place({ orderNumber: generateOrderNumber(), userId, address: input.address, ...priced, reservedUntil });
    log.debug(
      { orderId: placed.id, orderNumber: placed.orderNumber, total: placed.total, reservedUntil },
      'Checkout: priced, reserving stock, saving the order and redeeming promotions',
    );
    // The stock decrement is the write concurrent checkouts conflict on, so it goes first:
    // a losing attempt aborts before doing any other work.
    await inventory.reserve(placed.id, priced.items, reservedUntil, customerActor(userId), session);
    await orders.insert(placed, session);
    await pricing.redeem({ orderId: placed.id, userId }, breakdown.applied, session);
    await outbox().append(placed.pullEvents(), session);
    return placed;
  });
}

/** A customer's orders, newest first. */
export function listForUser(userId: string, limit?: number): Promise<Order[]> {
  log.debug({ userId, limit: limit ?? null }, "List: loading the customer's orders");
  return orders.loadForUser(userId, limit);
}

/** One of the customer's orders by its number, or their latest order when no number is given. */
export async function findForCustomer(userId: string, orderNumber?: string): Promise<Order | null> {
  log.debug(
    { userId, orderNumber: orderNumber ?? null },
    orderNumber ? 'Find: loading the order by number' : 'Find: loading the latest order',
  );
  if (orderNumber) return orders.loadByNumber(orderNumber, userId);
  const [latest] = await orders.loadForUser(userId, 1);
  return latest ?? null;
}

export async function getVisibleTo(id: string, user: AuthUser): Promise<Order> {
  log.debug({ orderId: id, userId: user.id }, 'Get: loading the order and checking who may see it');
  const order = await orders.load(id);
  if (!order) throw new NotFoundError('Order not found');
  if (order.userId !== user.id && !user.permissions.includes('orders:read')) {
    log.debug({ orderId: id, userId: user.id }, 'Get: refused, not the buyer and no orders:read permission');
    throw new ForbiddenError();
  }
  return order;
}

export async function getOwned(id: string, userId: string): Promise<Order> {
  log.debug({ orderId: id, userId }, "Get: loading the customer's own order");
  const order = await orders.load(id);
  if (!order) throw new NotFoundError('Order not found');
  if (order.userId !== userId) {
    log.debug({ orderId: id, userId }, 'Get: refused, the order belongs to someone else');
    throw new ForbiddenError();
  }
  return order;
}

/** When an unpaid order's stock will be released; undefined once it is paid or cancelled, or if it does not exist. */
export async function reservedUntil(orderId: string): Promise<Date | undefined> {
  return (await orders.load(orderId))?.reservedUntil;
}

export async function attachPaymentSession(orderId: string, provider: string, gatewayOrderId?: string): Promise<Order> {
  log.debug({ orderId, provider, gatewayOrderId: gatewayOrderId ?? null }, 'Payment: attaching the payment session to the order');
  return mutate({ orderId }, order => order.attachPaymentSession(provider, gatewayOrderId));
}

/**
 * Atomically and idempotently applies a captured payment. Concurrent confirmations of the same
 * order (client verify racing the webhook) conflict inside the transaction; the loser retries,
 * sees the order already paid and reports `alreadyProcessed` without touching stock again.
 */
export function confirmPayment(locator: OrderLocator, payment: CapturedPayment): Promise<PaymentConfirmation> {
  log.debug({ ...describeLocator(locator), by: payment.by }, 'Payment: confirming a captured payment');
  return inTransaction(async session => {
    const order = await locate(locator, session);
    if (order.isAwaitingPayment) {
      if (await inventory.commit(order.id, payment.by, session)) {
        log.debug({ orderId: order.id }, 'Payment: stock was still held, marking the order paid');
        order.pay(payment);
      } else {
        log.debug({ orderId: order.id }, 'Payment: the reservation is gone, cancelling and recording the late payment for a refund');
        order.cancel(payment.by, 'Stock no longer available');
        order.acceptLatePayment(payment);
      }
    } else if (!order.acceptLatePayment(payment)) {
      log.debug({ orderId: order.id, status: order.status }, 'Payment: already processed, nothing to do');
      return { order, alreadyProcessed: true };
    }
    await persist(order, session);
    return { order, alreadyProcessed: false };
  });
}

export async function cancel(id: string, user: AuthUser): Promise<Order> {
  const by = customerActor(user.id);
  log.debug({ orderId: id, userId: user.id }, 'Cancel: the customer is cancelling the order');
  return mutate({ orderId: id }, async (order, session) => {
    if (order.userId !== user.id) throw new ForbiddenError();
    order.cancelByCustomer(by, 'Cancelled by customer');
    await releaseIfCancelled(order, by, session);
  });
}

/** Customer refund: whole order, or specific delivered items within the refund window. */
export async function requestRefund(id: string, user: AuthUser, input: RefundRequestInput): Promise<Order> {
  log.debug({ orderId: id, userId: user.id, lines: input.lines?.length ?? 'all' }, 'Refund: the customer is requesting a refund');
  return mutate({ orderId: id }, order => {
    if (order.userId !== user.id) throw new ForbiddenError();
    order.requestRefund({ by: customerActor(user.id), reason: input.reason, lines: input.lines });
  });
}

/** Operator refund of the whole order or specific lines; not limited by the customer refund window. */
export async function adminRefund(id: string, adminId: string, input: RefundRequestInput): Promise<Order> {
  log.debug({ orderId: id, adminId, lines: input.lines?.length ?? 'all' }, 'Refund: staff are refunding the order');
  return mutate({ orderId: id }, order => {
    order.requestRefund({ by: staffActor(adminId), reason: input.reason, lines: input.lines, windowDays: Number.POSITIVE_INFINITY });
  });
}

export async function adminTransition(id: string, to: OrderStatus, adminId: string, note = ''): Promise<Order> {
  const by = staffActor(adminId);
  log.debug({ orderId: id, adminId, to }, 'Status: staff are moving the order');
  return mutate({ orderId: id }, async (order, session) => {
    order.applyAdminAction(to, by, note);
    await releaseIfCancelled(order, by, session);
  });
}

/** Cancels an unpaid order whose reservation expired. Safe to call repeatedly and concurrently. */
export async function expireReservation(orderId: string): Promise<boolean> {
  log.debug({ orderId }, 'Expiry: checking whether the unpaid order should be cancelled');
  const expired = await inTransaction(async session => {
    const order = await orders.load(orderId, session);
    if (!order?.isAwaitingPayment) {
      log.debug({ orderId, status: order?.status ?? null }, 'Expiry: nothing to do, the order is not awaiting payment');
      return false;
    }
    if (!(await inventory.release(order.id, SWEEP_ACTOR, 'Payment window expired', session))) {
      log.debug({ orderId }, 'Expiry: nothing to do, the reservation was already released or committed');
      return false;
    }
    order.cancel(SWEEP_ACTOR, 'Payment window expired');
    await persist(order, session);
    return true;
  });
  if (expired) log.info({ orderId }, 'Unpaid order expired and stock released');
  return expired;
}

export async function sweepExpiredReservations(now = new Date()): Promise<number> {
  const due = await inventory.expiredReservations(now);
  log.debug({ due: due.length }, 'Sweep: expiring the reservations whose payment window has closed');
  let expired = 0;
  for (const orderId of due) {
    if (await expireReservation(orderId)) expired++;
  }
  log.debug({ due: due.length, expired }, 'Sweep: done');
  return expired;
}

/** Claims the order's open refund for submission to the payment provider; null if there is none to claim. */
export function claimRefundSubmission(orderId: string): Promise<RefundSubmission | null> {
  log.debug({ orderId }, 'Refund: claiming the open refund for submission to the gateway');
  return inTransaction(async session => {
    const order = await locate({ orderId }, session);
    const claimed = order.beginRefundSubmission();
    if (claimed) await persist(order, session);
    log.debug({ orderId, claimed: !!claimed }, 'Refund: claim done');
    return claimed;
  });
}

/** Returns a claimed refund to the queue after a transient gateway error. */
export async function retryRefundSubmission(orderId: string): Promise<void> {
  log.debug({ orderId }, 'Refund: returning the claimed refund to the queue after a gateway error');
  await mutate({ orderId }, order => order.retryRefundSubmission());
}

/** The provider accepted the refund and will settle it later through a refund webhook. */
export async function markRefundPending(orderId: string, gatewayRefundId: string): Promise<void> {
  log.debug({ orderId, gatewayRefundId }, 'Refund: the gateway accepted it, waiting for its settlement webhook');
  await mutate({ orderId }, order => order.markRefundPending(gatewayRefundId));
}

/**
 * Settles the open refund and puts exactly its units back into stock in the same transaction.
 * Idempotent: returns null when there is nothing to settle (a webhook replay, or another refund).
 */
export function completeRefund(locator: OrderLocator, settlement: { by: string; gatewayRefundId?: string }): Promise<RefundDetails | null> {
  log.debug({ ...describeLocator(locator), by: settlement.by }, 'Refund: settling the open refund');
  return inTransaction(async session => {
    const order = await locate(locator, session);
    const settled = order.completeRefund(settlement);
    if (!settled) {
      log.debug({ orderId: order.id }, 'Refund: nothing to settle (a replay, or a different refund)');
      return null;
    }
    const note = `Refund ${order.orderNumber}`;
    log.debug(
      { orderId: order.id, amount: settled.amount, lines: settled.lines.length },
      'Refund: settled, putting the units back into stock',
    );
    await inventory.restockRefund(order.id, settled.lines, { shipped: order.hasShipped, actor: settlement.by, note }, session);
    await persist(order, session);
    return settled;
  });
}

/** Compensation: the money could not be returned, so the order goes back to its pre-refund status. */
export async function failRefund(locator: OrderLocator, failure: { by: string; reason: string }): Promise<Order> {
  log.debug({ ...describeLocator(locator), by: failure.by }, 'Refund: the gateway refused it, restoring the order');
  return mutate(locator, order => order.failRefund(failure));
}

/** Loads, changes and saves an order together with its domain events in one transaction. */
function mutate(locator: OrderLocator, change: (order: Order, session: Session) => unknown): Promise<Order> {
  return inTransaction(async session => {
    const order = await locate(locator, session);
    await change(order, session);
    await persist(order, session);
    return order;
  });
}

async function locate(locator: OrderLocator, session: Session): Promise<Order> {
  const order =
    'orderId' in locator
      ? await orders.load(locator.orderId, session)
      : 'gatewayOrderId' in locator
        ? await orders.loadByGatewayOrderId(locator.gatewayOrderId, session)
        : ((await orders.loadByGatewayRefundId(locator.gatewayRefundId, session)) ??
          (locator.paymentId ? await orders.loadByPaymentId(locator.paymentId, session) : null));
  if (!order) {
    log.debug(describeLocator(locator), 'Locate: no order matches');
    throw new NotFoundError('Order not found');
  }
  return order;
}

async function persist(order: Order, session: Session): Promise<void> {
  await orders.save(order, session);
  const events = order.pullEvents();
  if (events.length) log.debug({ orderId: order.id, events: events.map(e => e.name) }, 'Outbox: queueing the order events');
  await outbox().append(events, session);
}

/** An order cancelled before payment gives its reserved stock back in the same transaction. */
async function releaseIfCancelled(order: Order, by: string, session: Session): Promise<void> {
  if (order.status === 'cancelled') {
    log.debug({ orderId: order.id }, 'Cancel: the order is cancelled, releasing its reserved stock');
    await inventory.release(order.id, by, order.statusNote, session);
  }
}
