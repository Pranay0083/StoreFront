import type { CartLine } from '@storefront/contracts';
import { moduleLogger } from '../../core/logger';
import { CartModel, type CartRecord } from './cart.model';

const log = moduleLogger('cart.db');

export async function findByUser(userId: string): Promise<CartRecord | null> {
  log.debug({ userId }, 'DB carts.findOne: loading the saved bag of the user');
  const cart = await CartModel.findOne({ userId }).lean<CartRecord>();
  log.debug({ userId, lines: cart?.items.length ?? 0 }, 'DB carts.findOne: done');
  return cart;
}

export async function replaceLines(userId: string, lines: CartLine[]): Promise<void> {
  log.debug({ userId, lines: lines.length }, 'DB carts.updateOne: replacing the saved bag (upsert)');
  await CartModel.updateOne({ userId }, { $set: { items: lines } }, { upsert: true });
}

export async function clear(userId: string): Promise<void> {
  log.debug({ userId }, 'DB carts.updateOne: emptying the saved bag');
  await CartModel.updateOne({ userId }, { $set: { items: [] } });
}

export async function countNonEmpty(): Promise<number> {
  log.debug('DB carts.count: counting bags that hold at least one line');
  const count = await CartModel.countDocuments({ 'items.0': { $exists: true } });
  log.debug({ count }, 'DB carts.count: done');
  return count;
}

/** Non-empty carts last touched inside the window (oldest first), for reminder campaigns. */
export async function findIdle(window: { updatedBefore: Date; updatedAfter: Date }, limit: number): Promise<CartRecord[]> {
  log.debug({ ...window, limit }, 'DB carts.find: loading non-empty bags left idle inside the window');
  const carts = await CartModel.find({ 'items.0': { $exists: true }, updatedAt: { $lt: window.updatedBefore, $gt: window.updatedAfter } })
    .sort({ updatedAt: 1 })
    .limit(limit)
    .lean<CartRecord[]>();
  log.debug({ found: carts.length }, 'DB carts.find: done');
  return carts;
}
