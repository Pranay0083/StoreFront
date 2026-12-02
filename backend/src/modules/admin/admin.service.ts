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
import { logger } from '../../core/logger';
import type { UserDirectory } from '../auth/user.repository';
import type * as cartRepository from '../cart/cart.repository';
import type * as conversationRepository from '../agent/conversation.repository';
import type { StockReader } from '../inventory/stock.repository';
import type * as orderQueries from '../orders/order-queries';
import type { OrderRecord } from '../orders/order.model';
import type * as ordersModule from '../orders/orders.service';

// Transitional: this class still receives the conversation repository (now a function module).
type ConversationRepository = typeof conversationRepository;

// Transitional: this class still receives the cart repository (now a function module) through its constructor.
type CartRepository = typeof cartRepository;

// Transitional: this class still receives order queries (now a function module) through its constructor.
type OrderQueries = typeof orderQueries;

// Transitional: this class still receives orders (now a function module) through its constructor.
type OrdersService = typeof ordersModule;

const DAY_MS = 86_400_000;
const ORDERS_PAGE_SIZE = 20;

const sum = (counts: Partial<Record<OrderStatus, number>>, statuses: readonly OrderStatus[]) =>
  statuses.reduce((total, s) => total + (counts[s] ?? 0), 0);

export class AdminService {
  constructor(
    private readonly orders: OrderQueries,
    private readonly ordersService: OrdersService,
    private readonly users: Pick<UserDirectory, 'countByRole'>,
    private readonly carts: Pick<CartRepository, 'countNonEmpty'>,
    private readonly stock: StockReader,
    private readonly conversations: Pick<ConversationRepository, 'recentTranscripts'>,
  ) {}

  async stats(): Promise<DashboardStats> {
    const [summary, counts, customers, oldestToPack] = await Promise.all([
      this.orders.revenueSummary(),
      this.orders.countByStatus(),
      this.users.countByRole('customer'),
      this.orders.oldestWaitingSince('paid'),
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

  revenueByDay(days: number): Promise<DayRevenue[]> {
    return this.orders.revenueByDay(new Date(Date.now() - days * DAY_MS));
  }

  async funnel(): Promise<FunnelStage[]> {
    const [carts, counts] = await Promise.all([this.carts.countNonEmpty(), this.orders.countByStatus()]);
    const placed = sum(counts, Object.keys(counts) as OrderStatus[]);
    return [
      { stage: 'carts', count: carts + placed },
      { stage: 'placed', count: placed },
      { stage: 'paid', count: sum(counts, PAID_STATUSES) },
      { stage: 'delivered', count: counts.delivered ?? 0 },
    ];
  }

  topProducts(): Promise<TopProduct[]> {
    return this.orders.topProducts(6);
  }

  lowStock(threshold = LOW_STOCK_THRESHOLD): Promise<LowStockRow[]> {
    return this.stock.lowStock(threshold);
  }

  async listOrders(status: OrderStatus | undefined, page: number): Promise<AdminOrdersPage<OrderRecord>> {
    const { orders, total } = await this.orders.page({ status }, page, ORDERS_PAGE_SIZE);
    return { orders, total, page, pages: Math.ceil(total / ORDERS_PAGE_SIZE), pageSize: ORDERS_PAGE_SIZE };
  }

  async bulkTransition(ids: string[], to: OrderStatus, adminId: string): Promise<BulkTransitionResult> {
    const results: BulkTransitionResult = { updated: 0, rejected: [] };
    const numbers = await this.orders.orderNumbers(ids);
    for (const id of ids) {
      const orderNumber = numbers.get(id);
      if (!orderNumber) {
        results.rejected.push({ id, reason: 'Not found' });
        continue;
      }
      try {
        await this.ordersService.adminTransition(id, to, adminId, 'Bulk action');
        results.updated++;
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        results.rejected.push(e instanceof NotFoundError ? { id, reason: 'Not found' } : { id: orderNumber, reason: e.message });
      }
    }
    logger.info({ adminId, updated: results.updated, rejected: results.rejected.length }, 'Bulk order transition executed');
    return results;
  }

  async refundOrder(id: string, input: RefundRequestInput, adminId: string) {
    const order = await this.ordersService.adminRefund(id, adminId, input);
    logger.info({ adminId, orderId: id, refund: order.openRefund?.id, lines: input.lines?.length ?? 'all' }, 'Admin refund requested');
    return order;
  }

  listConversations() {
    return this.conversations.recentTranscripts(100);
  }
}
