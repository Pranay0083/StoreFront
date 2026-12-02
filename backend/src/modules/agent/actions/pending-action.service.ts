import { actionStatusCode, type AgentActionResults, type AgentActionType, type PendingActionView } from '@storefront/contracts';
import { config } from '../../../core/config/env';
import { AppError, ForbiddenError, NotFoundError } from '../../../core/errors';
import type { AuthUser } from '../../../core/http/types';
import { moduleLogger } from '../../../core/logger';
import * as cart from '../../cart/cart.service';
import * as orders from '../../orders/orders.service';
import { PendingActionModel, toView, type ActionPayloads, type PendingActionRecord } from './pending-action.model';

/*
 * Human-in-the-loop gate for agent write tools: the agent can only propose; the signed-in owner
 * confirms through an authenticated, CSRF-protected request, and execution goes through the
 * same services the rest of the API uses.
 */

const log = moduleLogger('agent.actions');

const PURGE_AFTER_MS = 30 * 24 * 3600_000;

interface ProposeInput<K extends AgentActionType = AgentActionType> {
  type: K;
  user: AuthUser;
  sessionId?: string;
  summary: string;
  payload: ActionPayloads[K];
}

type Executors = { [K in AgentActionType]: (payload: ActionPayloads[K], user: AuthUser) => Promise<AgentActionResults[K]> };

const executors: Executors = {
  add_to_cart: (p, user) => addToCart(p, user),
  cancel_order: async (p, user) => ({ orderNumber: p.orderNumber, status: (await orders.cancel(p.orderId, user)).status }),
  request_refund: async (p, user) => {
    const order = await orders.requestRefund(p.orderId, user, {
      reason: p.reason ?? 'Requested via shopping assistant',
      lines: p.lines,
    });
    return { orderNumber: p.orderNumber, status: order.status };
  },
};

/** Records the proposal, superseding any still-pending proposal of the same kind in this session. */
export async function propose<K extends AgentActionType>(input: ProposeInput<K>): Promise<PendingActionView> {
  const now = Date.now();
  const ttlMs = config().AGENT_ACTION_TTL_MINUTES * 60_000;
  log.debug(
    { userId: input.user.id, sessionId: input.sessionId, type: input.type },
    'Propose: expiring any earlier pending proposal of this kind in the session',
  );
  const superseded = await PendingActionModel.updateMany(
    { userId: input.user.id, sessionId: input.sessionId, type: input.type, status: 'pending' },
    { $set: { status: 'expired', resolvedAt: new Date() } },
  );
  const record = await PendingActionModel.create({
    type: input.type,
    userId: input.user.id,
    sessionId: input.sessionId,
    summary: input.summary,
    payload: input.payload,
    expiresAt: new Date(now + ttlMs),
    purgeAt: new Date(now + ttlMs + PURGE_AFTER_MS),
  });
  log.debug(
    { actionId: String(record._id), type: input.type, superseded: superseded.modifiedCount, expiresAt: record.expiresAt },
    'Propose: recorded, waiting for the customer to confirm',
  );
  return toView(record.toObject());
}

export async function confirm(id: string, user: AuthUser): Promise<PendingActionView> {
  log.debug({ actionId: id, userId: user.id }, 'Confirm: claiming the action if it is still pending and unexpired');
  const claimed = await PendingActionModel.findOneAndUpdate(
    { _id: id, userId: user.id, status: 'pending', expiresAt: { $gt: new Date() } },
    { $set: { status: 'executing' } },
    { new: true },
  ).lean<PendingActionRecord>();
  if (!claimed) throw await rejection(id, user);

  log.debug({ actionId: id, type: claimed.type }, 'Confirm: claimed, executing it through the normal services');
  let update: Partial<PendingActionRecord>;
  try {
    update = { status: 'completed', result: { ...(await execute(claimed, user)) } };
  } catch (err) {
    log.warn({ err, actionId: id, type: claimed.type }, 'Confirmed agent action failed');
    update = { status: 'failed', error: (err as Error).message };
  }
  const done = await PendingActionModel.findByIdAndUpdate(
    id,
    { $set: { ...update, resolvedAt: new Date() } },
    { new: true },
  ).lean<PendingActionRecord>();
  log.debug({ actionId: id, status: done!.status }, 'Confirm: done');
  return toView(done!);
}

export async function decline(id: string, user: AuthUser): Promise<PendingActionView> {
  log.debug({ actionId: id, userId: user.id }, 'Decline: marking the action declined if it is still pending');
  const declined = await PendingActionModel.findOneAndUpdate(
    { _id: id, userId: user.id, status: 'pending' },
    { $set: { status: 'declined', resolvedAt: new Date() } },
    { new: true },
  ).lean<PendingActionRecord>();
  if (!declined) throw await rejection(id, user);
  log.debug({ actionId: id }, 'Decline: done');
  return toView(declined);
}

function execute<K extends AgentActionType>(action: PendingActionRecord & { type: K }, user: AuthUser) {
  const run = executors[action.type] as Executors[K];
  return run(action.payload as ActionPayloads[K], user);
}

async function rejection(id: string, user: AuthUser) {
  const existing = await PendingActionModel.findById(id).lean<PendingActionRecord>();
  if (!existing) {
    log.debug({ actionId: id }, 'Action: refused, no such action');
    return new NotFoundError('Action not found');
  }
  if (String(existing.userId) !== user.id) {
    log.debug({ actionId: id, userId: user.id }, 'Action: refused, it belongs to another customer');
    return new ForbiddenError();
  }
  const view = toView(existing);
  log.debug({ actionId: id, status: view.status }, 'Action: refused, it is no longer pending');
  return new AppError(
    409,
    view.status === 'expired' ? 'This request has expired, please ask again' : `This request is already ${view.status}`,
    undefined,
    actionStatusCode(view.status),
  );
}

async function addToCart(p: ActionPayloads['add_to_cart'], user: AuthUser): Promise<AgentActionResults['add_to_cart']> {
  const current = await cart.getItems(user.id);
  const items = await cart.replaceItems(user.id, [
    ...current.map(i => ({ productId: i.productId, size: i.size, qty: i.qty })),
    { productId: p.productId, size: p.size, qty: p.qty },
  ]);
  const item = items.find(i => i.productId === p.productId && i.size === p.size);
  return { item: item ? { ...item, qty: p.qty } : null, cartCount: items.reduce((n, i) => n + i.qty, 0) };
}
