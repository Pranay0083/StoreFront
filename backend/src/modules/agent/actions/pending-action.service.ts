import { actionStatusCode, type AgentActionResults, type AgentActionType, type PendingActionView } from '@storefront/contracts';
import { AppError, ForbiddenError, NotFoundError } from '../../../core/errors';
import type { AuthUser } from '../../../core/http/types';
import { logger } from '../../../core/logger';
import type * as cartModule from '../../cart/cart.service';
import type * as ordersModule from '../../orders/orders.service';
import { PendingActionModel, toView, type ActionPayloads, type PendingActionRecord } from './pending-action.model';

// Transitional: this class still receives orders (now a function module) through its constructor.
type OrdersService = typeof ordersModule;

// Transitional: this class still receives the cart (now a function module) through its constructor.
type CartService = typeof cartModule;

const PURGE_AFTER_MS = 30 * 24 * 3600_000;

interface ProposeInput<K extends AgentActionType = AgentActionType> {
  type: K;
  user: AuthUser;
  sessionId?: string;
  summary: string;
  payload: ActionPayloads[K];
}

type Executors = { [K in AgentActionType]: (payload: ActionPayloads[K], user: AuthUser) => Promise<AgentActionResults[K]> };

/**
 * Human-in-the-loop gate for agent write tools: the agent can only propose; the signed-in owner
 * confirms through an authenticated, CSRF-protected request, and execution goes through the
 * same services the rest of the API uses.
 */
export class PendingActionService {
  private readonly executors: Executors = {
    add_to_cart: (p, user) => this.addToCart(p, user),
    cancel_order: async (p, user) => ({ orderNumber: p.orderNumber, status: (await this.orders.cancel(p.orderId, user)).status }),
    request_refund: async (p, user) => {
      const order = await this.orders.requestRefund(p.orderId, user, {
        reason: p.reason ?? 'Requested via shopping assistant',
        lines: p.lines,
      });
      return { orderNumber: p.orderNumber, status: order.status };
    },
  };

  constructor(
    private readonly cart: CartService,
    private readonly orders: OrdersService,
    private readonly ttlMs: number,
  ) {}

  /** Records the proposal, superseding any still-pending proposal of the same kind in this session. */
  async propose<K extends AgentActionType>(input: ProposeInput<K>): Promise<PendingActionView> {
    const now = Date.now();
    await PendingActionModel.updateMany(
      { userId: input.user.id, sessionId: input.sessionId, type: input.type, status: 'pending' },
      { $set: { status: 'expired', resolvedAt: new Date() } },
    );
    const record = await PendingActionModel.create({
      type: input.type,
      userId: input.user.id,
      sessionId: input.sessionId,
      summary: input.summary,
      payload: input.payload,
      expiresAt: new Date(now + this.ttlMs),
      purgeAt: new Date(now + this.ttlMs + PURGE_AFTER_MS),
    });
    return toView(record.toObject());
  }

  async confirm(id: string, user: AuthUser): Promise<PendingActionView> {
    const claimed = await PendingActionModel.findOneAndUpdate(
      { _id: id, userId: user.id, status: 'pending', expiresAt: { $gt: new Date() } },
      { $set: { status: 'executing' } },
      { new: true },
    ).lean<PendingActionRecord>();
    if (!claimed) throw await this.rejection(id, user);

    let update: Partial<PendingActionRecord>;
    try {
      update = { status: 'completed', result: { ...(await this.execute(claimed, user)) } };
    } catch (err) {
      logger.warn({ err, actionId: id, type: claimed.type }, 'Confirmed agent action failed');
      update = { status: 'failed', error: (err as Error).message };
    }
    const done = await PendingActionModel.findByIdAndUpdate(
      id,
      { $set: { ...update, resolvedAt: new Date() } },
      { new: true },
    ).lean<PendingActionRecord>();
    return toView(done!);
  }

  async decline(id: string, user: AuthUser): Promise<PendingActionView> {
    const declined = await PendingActionModel.findOneAndUpdate(
      { _id: id, userId: user.id, status: 'pending' },
      { $set: { status: 'declined', resolvedAt: new Date() } },
      { new: true },
    ).lean<PendingActionRecord>();
    if (!declined) throw await this.rejection(id, user);
    return toView(declined);
  }

  private execute<K extends AgentActionType>(action: PendingActionRecord & { type: K }, user: AuthUser) {
    const run = this.executors[action.type] as Executors[K];
    return run(action.payload as ActionPayloads[K], user);
  }

  private async rejection(id: string, user: AuthUser) {
    const existing = await PendingActionModel.findById(id).lean<PendingActionRecord>();
    if (!existing) return new NotFoundError('Action not found');
    if (String(existing.userId) !== user.id) return new ForbiddenError();
    const view = toView(existing);
    return new AppError(
      409,
      view.status === 'expired' ? 'This request has expired, please ask again' : `This request is already ${view.status}`,
      undefined,
      actionStatusCode(view.status),
    );
  }

  private async addToCart(p: ActionPayloads['add_to_cart'], user: AuthUser): Promise<AgentActionResults['add_to_cart']> {
    const current = await this.cart.getItems(user.id);
    const items = await this.cart.replaceItems(user.id, [
      ...current.map(i => ({ productId: i.productId, size: i.size, qty: i.qty })),
      { productId: p.productId, size: p.size, qty: p.qty },
    ]);
    const item = items.find(i => i.productId === p.productId && i.size === p.size);
    return { item: item ? { ...item, qty: p.qty } : null, cartCount: items.reduce((n, i) => n + i.qty, 0) };
  }
}
