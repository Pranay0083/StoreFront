import { Types } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import type { Session } from '../../core/persistence/transaction';
import { InventoryMovementModel, type InventoryMovementRecord, type MovementType } from './inventory-movement.model';

/*
 * Append-only access to the stock ledger: there is deliberately no update or delete.
 */

const log = moduleLogger('inventory.ledger');

export interface NewMovement {
  productId: string;
  size: string;
  type: MovementType;
  qty: number;
  delta: number;
  orderId?: string;
  actor: string;
  note?: string;
}

interface LedgerBalance {
  productId: string;
  size: string;
  balance: number;
}

export async function append(movements: NewMovement[], session?: Session): Promise<void> {
  if (!movements.length) {
    log.debug('DB inventorymovements.insertMany: skipped, nothing to record');
    return;
  }
  log.debug(
    { count: movements.length, movements: movements.map(m => `${m.type} ${m.productId}/${m.size} ${m.delta >= 0 ? '+' : ''}${m.delta}`) },
    'DB inventorymovements.insertMany: appending ledger movements',
  );
  await InventoryMovementModel.insertMany(movements, { session });
  log.debug({ count: movements.length }, 'DB inventorymovements.insertMany: done');
}

export async function list(filter: { productId?: string; orderId?: string }, limit = 100): Promise<InventoryMovementRecord[]> {
  log.debug({ ...filter, limit }, 'DB inventorymovements.find: listing movements, newest first');
  const movements = await InventoryMovementModel.find({
    ...(filter.productId && { productId: new Types.ObjectId(filter.productId) }),
    ...(filter.orderId && { orderId: new Types.ObjectId(filter.orderId) }),
  })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean<InventoryMovementRecord[]>();
  log.debug({ count: movements.length }, 'DB inventorymovements.find: done');
  return movements;
}

/** Sum of every movement's delta per variant: what stock should be if nothing bypassed the ledger. */
export async function balances(): Promise<LedgerBalance[]> {
  log.debug('DB inventorymovements.aggregate: summing deltas per product and size');
  const rows = await InventoryMovementModel.aggregate<{ _id: { productId: Types.ObjectId; size: string }; balance: number }>([
    { $group: { _id: { productId: '$productId', size: '$size' }, balance: { $sum: '$delta' } } },
  ]);
  log.debug({ variants: rows.length }, 'DB inventorymovements.aggregate: done');
  return rows.map(r => ({ productId: String(r._id.productId), size: r._id.size, balance: r.balance }));
}
