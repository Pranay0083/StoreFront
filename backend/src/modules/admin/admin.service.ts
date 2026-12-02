import {
  PAID_STATUSES,
  type AdminOrdersPage,
  type BulkTransitionResult,
  type DashboardStats,
  type DayRevenue,
  type FunnelStage,
  LOW_STOCK_THRESHOLD,
  type LowStockRow,
  type OrderStatus,
  type RefundRequestInput,
  type TopProduct,
} from '@storefront/contracts';
import { AppError, NotFoundError } from '../../core/errors';
import { moduleLogger } from '../../core/logger';
import * as conversations from '../agent/conversation.repository';
import * as users from '../auth/user.repository';
import * as carts from '../cart/cart.repository';
import * as stock from '../inventory/stock.repository';
import * as orderQueries from '../orders/order-queries';
import type { OrderRecord } from '../orders/order.model';
import * as orders from '../orders/orders.service';

/*
 * The back office's read models (dashboard, low stock, order list, transcripts) and its bulk order actions.
 */

const log = moduleLogger('admin');

const DAY_MS = 86_400_000;
const ORDERS_PAGE_SIZE = 20;

const sum = (counts: Partial<Record<OrderStatus, number>>, statuses: readonly OrderStatus[]) =>
  statuses.reduce((total, s) => total + (counts[s] ?? 0), 0);

export async function stats(): Promise<DashboardStats> {
  log.debug('Dashboard: loading revenue, order counts, customers and the oldest order to pack');
  const [summary, counts, customers, oldestToPack] = await Promise.all([
    orderQueries.revenueSummary(),
    orderQueries.countByStatus(),
    users.countByRole('customer'),
    orderQueries.oldestWaitingSince('paid'),
  ]);
  return {
    revenue: summary.revenue,
    paidOrders: summary.orders,
    avgOrderValue: Math.round(summary.avg),
    totalOrders: sum(counts, Object.keys(counts) as OrderStatus[]),
    customers,
    toPack: counts.paid ?? 0,
    ...(oldestToPack && { oldestToPackSince: oldestToPack.toISOString() }),
  };
}

export function revenueByDay(days: number): Promise<DayRevenue[]> {
  log.debug({ days }, 'Dashboard: loading revenue per day');
  return orderQueries.revenueByDay(new Date(Date.now() - days * DAY_MS));
}

export async function funnel(): Promise<FunnelStage[]> {
  log.debug('Dashboard: loading the funnel (bags, placed, paid, delivered)');
  const [cartCount, counts] = await Promise.all([carts.countNonEmpty(), orderQueries.countByStatus()]);
  const placed = sum(counts, Object.keys(counts) as OrderStatus[]);
  return [
    { stage: 'carts', count: cartCount + placed },
    { stage: 'placed', count: placed },
    { stage: 'paid', count: sum(counts, PAID_STATUSES) },
    { stage: 'delivered', count: counts.delivered ?? 0 },
  ];
}

export function topProducts(): Promise<TopProduct[]> {
  log.debug('Dashboard: loading the top products');
  return orderQueries.topProducts(6);
}

export function lowStock(threshold = LOW_STOCK_THRESHOLD): Promise<LowStockRow[]> {
  log.debug({ threshold }, 'Dashboard: loading the variants below the low-stock threshold');
  return stock.lowStock(threshold);
}

export async function listOrders(status: OrderStatus | undefined, page: number): Promise<AdminOrdersPage<OrderRecord>> {
  log.debug({ status: status ?? 'all', page }, 'Orders: loading a page');
  const { orders: rows, total } = await orderQueries.page({ status }, page, ORDERS_PAGE_SIZE);
  return { orders: rows, total, page, pages: Math.ceil(total / ORDERS_PAGE_SIZE), pageSize: ORDERS_PAGE_SIZE };
}

/** Moves each order on its own: one that cannot make the transition is reported, the rest still move. */
export async function bulkTransition(ids: string[], to: OrderStatus, adminId: string): Promise<BulkTransitionResult> {
  log.debug({ adminId, orders: ids.length, to }, 'Bulk transition: got the request');
  const results: BulkTransitionResult = { updated: 0, rejected: [] };
  const numbers = await orderQueries.orderNumbers(ids);
  for (const id of ids) {
    const orderNumber = numbers.get(id);
    if (!orderNumber) {
      log.debug({ orderId: id }, 'Bulk transition: skipped, the order does not exist');
      results.rejected.push({ id, reason: 'Not found' });
      continue;
    }
    try {
      await orders.adminTransition(id, to, adminId, 'Bulk action');
      results.updated++;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      log.debug({ orderId: id, reason: e.message }, 'Bulk transition: rejected for this order');
      results.rejected.push(e instanceof NotFoundError ? { id, reason: 'Not found' } : { id: orderNumber, reason: e.message });
    }
  }
  log.info({ adminId, updated: results.updated, rejected: results.rejected.length }, 'Bulk order transition executed');
  return results;
}

export async function refundOrder(id: string, input: RefundRequestInput, adminId: string) {
  log.debug({ adminId, orderId: id, lines: input.lines?.length ?? 'all' }, 'Refund: got the admin request');
  const order = await orders.adminRefund(id, adminId, input);
  log.info({ adminId, orderId: id, refund: order.openRefund?.id, lines: input.lines?.length ?? 'all' }, 'Admin refund requested');
  return order;
}

export function listConversations() {
  log.debug('Transcripts: loading the latest assistant conversations');
  return conversations.recentTranscripts(100);
}
