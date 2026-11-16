import {
  customerActor,
  staffActor,
  systemActor,
  type CreateOrderInput,
  type OrderPricing,
  type OrderStatus,
  type PriceBreakdown,
  type RefundRequestInput,
} from '@storefront/contracts';
import type { Logger } from 'pino';
import { AppError, ForbiddenError, NotFoundError } from '../../core/errors';
import type { OutboxRelay } from '../../core/events/outbox-relay';
import type { OutboxStore } from '../../core/events/outbox.store';
import type { AuthUser } from '../../core/http/types';
import type { Session, TransactionRunner } from '../../core/persistence/transaction';
import type { CartService } from '../cart/cart.service';
import type { InventoryService } from '../inventory/inventory.service';
import type { PricingEngine } from '../pricing/pricing.service';
import { generateOrderNumber } from './order-number';
import { Order, type CapturedPayment, type RefundDetails, type RefundSubmission } from './order.aggregate';
import type { OrderRepository } from './order.repository';

export type OrderLocator = { orderId: string } | { gatewayOrderId: string } | { gatewayRefundId: string; paymentId?: string };

interface PaymentConfirmation {
  order: Order;
  alreadyProcessed: boolean;
}

const SWEEP_ACTOR = systemActor('reservation-expiry');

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
    shipping: breakdown.shipping - breakdown.shippingDiscount,
  };
}

export class OrdersService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly pricing: PricingEngine,
    private readonly cart: CartService,
    private readonly inventory: InventoryService,
    private readonly outbox: OutboxStore,
    private readonly relay: OutboxRelay,
    private readonly tx: TransactionRunner,
    private readonly logger: Logger,
    private readonly config: { reservationTtlMs: number },
  ) {}

  /**
   * Places an order in one transaction: price the cart with the promotion engine (verifying the
   * client's quote when one is supplied), reserve stock with guarded decrements, count promotion
   * usage and record OrderPlaced. Either all of it commits or none of it does.
   */
  async create(input: CreateOrderInput, user: AuthUser): Promise<Order> {
    const order = await this.inventory.whileAvailable(input.items, () => this.place(input, user.id));
    await this.cart.clear(user.id);
    this.relay.notify();
    this.logger.info(
      { orderId: order.id, orderNumber: order.orderNumber, userId: user.id, total: order.total, promotions: order.appliedPromotionIds },
      'Order created',
    );
    return order;
  }

  private place(input: CreateOrderInput, userId: string): Promise<Order> {
    const cart = { items: input.items, codes: input.codes, ...(input.paymentMethod && { paymentMethod: input.paymentMethod }) };
    return this.tx.run(async session => {
      const breakdown = input.quoteId
        ? await this.pricing.verifyQuote(input.quoteId, cart, { userId })
        : await this.pricing.price(cart, { userId });
      if (breakdown.rejectedCodes.length) throw new CodeRejectedError(breakdown.rejectedCodes);
      const priced = orderPricingFrom(breakdown, cart.codes, input.quoteId);
      const reservedUntil = new Date(Date.now() + this.config.reservationTtlMs);

      const placed = Order.place({ orderNumber: generateOrderNumber(), userId, address: input.address, ...priced, reservedUntil });
      // The stock decrement is the write concurrent checkouts conflict on, so it goes first:
      // a losing attempt aborts before doing any other work.
      await this.inventory.reserve(placed.id, priced.items, reservedUntil, customerActor(userId), session);
      await this.orders.insert(placed, session);
      await this.pricing.redeem({ orderId: placed.id, userId }, breakdown.applied, session);
      await this.outbox.append(placed.pullEvents(), session);
      return placed;
    });
  }

  /** A customer's orders, newest first. */
  listForUser(userId: string, limit?: number): Promise<Order[]> {
    return this.orders.loadForUser(userId, limit);
  }

  /** One of the customer's orders by its number, or their latest order when no number is given. */
  async findForCustomer(userId: string, orderNumber?: string): Promise<Order | null> {
    if (orderNumber) return this.orders.loadByNumber(orderNumber, userId);
    const [latest] = await this.orders.loadForUser(userId, 1);
    return latest ?? null;
  }

  async getVisibleTo(id: string, user: AuthUser): Promise<Order> {
    const order = await this.orders.load(id);
    if (!order) throw new NotFoundError('Order not found');
    if (order.userId !== user.id && !user.permissions.includes('orders:read')) throw new ForbiddenError();
    return order;
  }

  async getOwned(id: string, userId: string): Promise<Order> {
    const order = await this.orders.load(id);
    if (!order) throw new NotFoundError('Order not found');
    if (order.userId !== userId) throw new ForbiddenError();
    return order;
  }

  /** When an unpaid order's stock will be released; undefined once it is paid or cancelled, or if it does not exist. */
  async reservedUntil(orderId: string): Promise<Date | undefined> {
    return (await this.orders.load(orderId))?.reservedUntil;
  }

  async attachPaymentSession(orderId: string, provider: string, gatewayOrderId?: string): Promise<Order> {
    return this.mutate({ orderId }, order => order.attachPaymentSession(provider, gatewayOrderId));
  }

  /**
   * Atomically and idempotently applies a captured payment. Concurrent confirmations of the same
   * order (client verify racing the webhook) conflict inside the transaction; the loser retries,
   * sees the order already paid and reports `alreadyProcessed` without touching stock again.
   */
  async confirmPayment(locator: OrderLocator, payment: CapturedPayment): Promise<PaymentConfirmation> {
    const result = await this.tx.run(async session => {
      const order = await this.locate(locator, session);
      if (order.isAwaitingPayment) {
        if (await this.inventory.commit(order.id, payment.by, session)) {
          order.pay(payment);
        } else {
          order.cancel(payment.by, 'Stock no longer available');
          order.acceptLatePayment(payment);
        }
      } else if (!order.acceptLatePayment(payment)) {
        return { order, alreadyProcessed: true };
      }
      await this.persist(order, session);
      return { order, alreadyProcessed: false };
    });
    if (!result.alreadyProcessed) this.relay.notify();
    return result;
  }

  async cancel(id: string, user: AuthUser): Promise<Order> {
    const by = customerActor(user.id);
    return this.mutate({ orderId: id }, async (order, session) => {
      if (order.userId !== user.id) throw new ForbiddenError();
      order.cancelByCustomer(by, 'Cancelled by customer');
      await this.releaseIfCancelled(order, by, session);
    });
  }

  /** Customer refund: whole order, or specific delivered items within the refund window. */
  async requestRefund(id: string, user: AuthUser, input: RefundRequestInput): Promise<Order> {
    return this.mutate({ orderId: id }, order => {
      if (order.userId !== user.id) throw new ForbiddenError();
      order.requestRefund({ by: customerActor(user.id), reason: input.reason, lines: input.lines });
    });
  }

  /** Operator refund of the whole order or specific lines; not limited by the customer refund window. */
  async adminRefund(id: string, adminId: string, input: RefundRequestInput): Promise<Order> {
    return this.mutate({ orderId: id }, order => {
      order.requestRefund({ by: staffActor(adminId), reason: input.reason, lines: input.lines, windowDays: Number.POSITIVE_INFINITY });
    });
  }

  async adminTransition(id: string, to: OrderStatus, adminId: string, note = ''): Promise<Order> {
    const by = staffActor(adminId);
    return this.mutate({ orderId: id }, async (order, session) => {
      order.applyAdminAction(to, by, note);
      await this.releaseIfCancelled(order, by, session);
    });
  }

  /** Cancels an unpaid order whose reservation expired. Safe to call repeatedly and concurrently. */
  async expireReservation(orderId: string): Promise<boolean> {
    const expired = await this.tx.run(async session => {
      const order = await this.orders.load(orderId, session);
      if (!order?.isAwaitingPayment) return false;
      if (!(await this.inventory.release(order.id, SWEEP_ACTOR, 'Payment window expired', session))) return false;
      order.cancel(SWEEP_ACTOR, 'Payment window expired');
      await this.persist(order, session);
      return true;
    });
    if (expired) {
      this.relay.notify();
      this.logger.info({ orderId }, 'Unpaid order expired and stock released');
    }
    return expired;
  }

  async sweepExpiredReservations(now = new Date()): Promise<number> {
    let expired = 0;
    for (const orderId of await this.inventory.expiredReservations(now)) {
      if (await this.expireReservation(orderId)) expired++;
    }
    return expired;
  }

  /** Claims the order's open refund for submission to the payment provider; null if there is none to claim. */
  async claimRefundSubmission(orderId: string): Promise<RefundSubmission | null> {
    const submission = await this.tx.run(async session => {
      const order = await this.locate({ orderId }, session);
      const claimed = order.beginRefundSubmission();
      if (claimed) await this.persist(order, session);
      return claimed;
    });
    if (submission) this.relay.notify();
    return submission;
  }

  /** Returns a claimed refund to the queue after a transient gateway error. */
  async retryRefundSubmission(orderId: string): Promise<void> {
    await this.mutate({ orderId }, order => order.retryRefundSubmission());
  }

  /** The provider accepted the refund and will settle it later through a refund webhook. */
  async markRefundPending(orderId: string, gatewayRefundId: string): Promise<void> {
    await this.mutate({ orderId }, order => order.markRefundPending(gatewayRefundId));
  }

  /**
   * Settles the open refund and puts exactly its units back into stock in the same transaction.
   * Idempotent: returns null when there is nothing to settle (a webhook replay, or another refund).
   */
  async completeRefund(locator: OrderLocator, settlement: { by: string; gatewayRefundId?: string }): Promise<RefundDetails | null> {
    const refund = await this.tx.run(async session => {
      const order = await this.locate(locator, session);
      const settled = order.completeRefund(settlement);
      if (!settled) return null;
      const note = `Refund ${order.orderNumber}`;
      await this.inventory.restockRefund(order.id, settled.lines, { shipped: order.hasShipped, actor: settlement.by, note }, session);
      await this.persist(order, session);
      return settled;
    });
    if (refund) this.relay.notify();
    return refund;
  }

  /** Compensation: the money could not be returned, so the order goes back to its pre-refund status. */
  async failRefund(locator: OrderLocator, failure: { by: string; reason: string }): Promise<Order> {
    return this.mutate(locator, order => order.failRefund(failure));
  }

  /** Loads, changes and saves an order together with its domain events in one transaction. */
  private async mutate(locator: OrderLocator, change: (order: Order, session: Session) => unknown): Promise<Order> {
    const order = await this.tx.run(async session => {
      const loaded = await this.locate(locator, session);
      await change(loaded, session);
      await this.persist(loaded, session);
      return loaded;
    });
    this.relay.notify();
    return order;
  }

  private async locate(locator: OrderLocator, session: Session): Promise<Order> {
    const order =
      'orderId' in locator
        ? await this.orders.load(locator.orderId, session)
        : 'gatewayOrderId' in locator
          ? await this.orders.loadByGatewayOrderId(locator.gatewayOrderId, session)
          : ((await this.orders.loadByGatewayRefundId(locator.gatewayRefundId, session)) ??
            (locator.paymentId ? await this.orders.loadByPaymentId(locator.paymentId, session) : null));
    if (!order) throw new NotFoundError('Order not found');
    return order;
  }

  private async persist(order: Order, session: Session): Promise<void> {
    await this.orders.save(order, session);
    await this.outbox.append(order.pullEvents(), session);
  }

  /** An order cancelled before payment gives its reserved stock back in the same transaction. */
  private async releaseIfCancelled(order: Order, by: string, session: Session): Promise<void> {
    if (order.status === 'cancelled') await this.inventory.release(order.id, by, order.statusNote, session);
  }
}
