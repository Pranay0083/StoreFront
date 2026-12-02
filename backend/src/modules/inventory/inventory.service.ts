import { lineKey, type StockReconciliation, stockOf } from '@storefront/contracts';
import { ConflictError, NotFoundError } from '../../core/errors';
import { domainEvent, type StockLine } from '../../core/events/domain-events';
import { outbox } from '../../core/events/outbox.store';
import { moduleLogger } from '../../core/logger';
import { KeyedMutex } from '../../core/persistence/keyed-mutex';
import type { Session } from '../../core/persistence/transaction';
import type { InventoryMovementRecord } from './inventory-movement.model';
import * as ledger from './inventory-movement.repository';
import type { NewMovement } from './inventory-movement.repository';
import { openingBalance } from './opening-balances';
import * as reservations from './stock-reservation.repository';
import * as stock from './stock.repository';

/*
 * Owns every change to sellable stock and records each one in the append-only ledger.
 */

const log = moduleLogger('inventory');

interface ReservableLine extends StockLine {
  title: string;
}

export class InsufficientStockError extends ConflictError {
  constructor(
    readonly productId: string,
    readonly size: string,
    readonly available: number,
    title: string,
  ) {
    super(`Only ${available} left of ${title} (${size})`);
  }
}

/** Expired reservations handled per sweep; the next sweep picks up the rest. */
const EXPIRED_BATCH = 100;

/** One queue per variant for this process's checkouts (see `whileAvailable`). */
const variantLocks = new KeyedMutex();

const summarize = (lines: readonly StockLine[]) => lines.map(l => `${l.productId}/${l.size} x${l.qty}`);

/**
 * Runs a checkout for these lines once no other checkout in this process is working on the same
 * variants, so they queue here instead of aborting each other in MongoDB. A sold-out variant is
 * refused before the checkout opens a transaction; `reserve` inside it remains the authoritative check.
 */
export async function whileAvailable<T>(lines: readonly StockLine[], checkout: () => Promise<T>): Promise<T> {
  log.debug({ lines: summarize(lines) }, 'Checkout: waiting for the variant locks');
  return variantLocks.run(lines.map(lineKey), async () => {
    log.debug({ lines: summarize(lines) }, 'Checkout: got the variant locks, pre-checking availability');
    await assertAvailable(lines);
    return checkout();
  });
}

/** Unknown products and sizes are let through: pricing rejects them with a clearer message. */
async function assertAvailable(lines: readonly StockLine[]): Promise<void> {
  for (const line of lines) {
    const product = await stock.findStockLevels(line.productId);
    const available = stockOf(product, line.size);
    if (product && available !== undefined && available < line.qty) {
      log.debug({ productId: line.productId, size: line.size, wanted: line.qty, available }, 'Checkout: refused, not enough stock');
      throw new InsufficientStockError(line.productId, line.size, available, product.title);
    }
  }
  log.debug('Checkout: pre-check passed');
}

/** Takes stock for an order (all-or-nothing within the caller's transaction) and holds it until `expiresAt`. */
export async function reserve(
  orderId: string,
  lines: readonly ReservableLine[],
  expiresAt: Date,
  actor: string,
  session: Session,
): Promise<void> {
  log.debug({ orderId, lines: summarize(lines), expiresAt }, 'Reserve: taking stock for the order');
  for (const line of lines) {
    if (!(await stock.tryDecrement(line.productId, line.size, line.qty, session))) {
      const available = stockOf(await stock.findStockLevels(line.productId, session), line.size) ?? 0;
      log.debug({ orderId, productId: line.productId, size: line.size, wanted: line.qty, available }, 'Reserve: failed, not enough stock');
      throw new InsufficientStockError(line.productId, line.size, available, line.title);
    }
  }
  const items = lines.map(({ productId, size, qty }) => ({ productId, size, qty }));
  await reservations.create({ orderId, items, expiresAt }, session);
  await record(
    items.map(i => movement(i, 'RESERVE', -i.qty, orderId, actor)),
    session,
  );
  log.debug({ orderId }, 'Reserve: done');
}

/** Converts an active reservation into a sale. Returns false if there was no active reservation to commit. */
export async function commit(orderId: string, actor: string, session: Session): Promise<boolean> {
  log.debug({ orderId }, 'Commit: turning the reservation into a sale');
  const reservation = await reservations.transition(orderId, 'active', 'committed', session);
  if (!reservation) {
    log.debug({ orderId }, 'Commit: nothing to do, no active reservation');
    return false;
  }
  await record(
    reservation.items.map(i => movement(toLine(i), 'SALE', 0, orderId, actor)),
    session,
  );
  return true;
}

/** Returns reserved-but-unpaid units to stock. Idempotent: only an active reservation is released. */
export async function release(orderId: string, actor: string, note: string, session: Session): Promise<boolean> {
  log.debug({ orderId, note }, 'Release: returning reserved units to stock');
  const reservation = await reservations.transition(orderId, 'active', 'released', session);
  if (!reservation) {
    log.debug({ orderId }, 'Release: nothing to do, no active reservation');
    return false;
  }
  await restock(
    reservation.items.map(i => toLine(i)),
    'RELEASE',
    orderId,
    actor,
    note,
    session,
  );
  return true;
}

/**
 * Puts refunded units of a sale back into stock: RETURN for goods coming back from the customer,
 * RELEASE for orders that never shipped. Only sold reservations take units back, never more than were
 * sold per line, and the reservation becomes `returned` once every unit is back. Returns false when
 * the order has no sale to restock (e.g. its reservation was released before a late payment).
 */
export async function restockRefund(
  orderId: string,
  lines: readonly StockLine[],
  refund: { shipped: boolean; actor: string; note: string },
  session: Session,
): Promise<boolean> {
  log.debug({ orderId, lines: summarize(lines), shipped: refund.shipped }, 'Refund restock: putting refunded units back');
  const reservation = await reservations.findByOrder(orderId, session);
  if (!reservation || (reservation.status !== 'committed' && reservation.status !== 'partially_returned')) {
    log.debug({ orderId, status: reservation?.status ?? null }, 'Refund restock: nothing to do, the order has no sale to restock');
    return false;
  }
  const items = reservation.items.map(i => ({ ...toLine(i), returnedQty: i.returnedQty ?? 0 }));
  for (const line of lines) {
    const item = items.find(i => i.productId === line.productId && i.size === line.size);
    if (!item || item.returnedQty + line.qty > item.qty) {
      log.debug({ orderId, productId: line.productId, size: line.size, qty: line.qty }, 'Refund restock: refused, more than was sold');
      throw new ConflictError(`Cannot return ${line.qty} of ${line.productId} (${line.size}) for order ${orderId}`);
    }
    item.returnedQty += line.qty;
  }
  const next = items.every(i => i.returnedQty >= i.qty) ? 'returned' : 'partially_returned';
  if (!(await reservations.recordReturns(orderId, reservation.status, items, next, session))) {
    throw new ConflictError(`Stock for order ${orderId} was returned concurrently, please retry`);
  }
  await restock(
    lines.map(({ productId, size, qty }) => ({ productId, size, qty })),
    refund.shipped ? 'RETURN' : 'RELEASE',
    orderId,
    refund.actor,
    refund.note,
    session,
  );
  log.debug({ orderId, reservationStatus: next }, 'Refund restock: done');
  return true;
}

/** Orders whose stock is still held although their payment window has closed, oldest first. */
export function expiredReservations(now: Date): Promise<string[]> {
  return reservations.expiredOrderIds(now, EXPIRED_BATCH);
}

export async function recordOpeningStock(
  productId: string,
  sizes: Array<{ size: string; stock: number }>,
  actor: string,
  session: Session,
): Promise<void> {
  log.debug({ productId, sizes: sizes.map(s => `${s.size}:${s.stock}`) }, 'Opening stock: recording a new product’s starting stock');
  await record(
    sizes.filter(s => s.stock !== 0).map(s => openingBalance(productId, s.size, s.stock, actor)),
    session,
  );
}

/**
 * Applies absolute stock levels from an admin edit as ADJUST movements against the current levels.
 * Must run in a transaction so a concurrent checkout either commits first or retries after this one.
 */
export async function setStockLevels(
  productId: string,
  sizes: Array<{ size: string; stock: number }>,
  actor: string,
  session: Session,
): Promise<void> {
  log.debug({ productId, sizes: sizes.map(s => `${s.size}:${s.stock}`) }, 'Stock edit: applying new stock levels');
  const current = await stock.findStockLevels(productId, session);
  if (!current) throw new NotFoundError('Product not found');
  const before = new Map(current.sizes.map(s => [s.size, s.stock]));
  const after = new Map(sizes.map(s => [s.size, s.stock]));
  const movements: NewMovement[] = [];
  for (const size of new Set([...before.keys(), ...after.keys()])) {
    const delta = (after.get(size) ?? 0) - (before.get(size) ?? 0);
    if (delta === 0) continue;
    const note = !after.has(size) ? 'Size removed' : !before.has(size) ? 'Size added' : 'Manual stock edit';
    movements.push(movement({ productId, size, qty: Math.abs(delta) }, 'ADJUST', delta, undefined, actor, note));
  }
  log.debug({ productId, adjustments: movements.length }, 'Stock edit: computed the adjustments');
  await record(movements, session);
}

export function movements(filter: { productId?: string; orderId?: string }, limit: number): Promise<InventoryMovementRecord[]> {
  return ledger.list(filter, limit);
}

/** Proves the ledger and the stock counters agree: for every variant, sum(delta) must equal stock. */
export async function reconcile(): Promise<StockReconciliation> {
  log.debug('Reconcile: comparing the ledger with the stock counters');
  const [balances, products] = await Promise.all([ledger.balances(), stock.allStockLevels()]);
  const byVariant = new Map(balances.map(b => [lineKey(b), b.balance]));
  const mismatches: StockReconciliation['mismatches'] = [];
  let variantsChecked = 0;
  for (const p of products) {
    for (const s of p.sizes) {
      variantsChecked++;
      const balance = byVariant.get(lineKey({ productId: String(p._id), size: s.size })) ?? 0;
      if (balance !== s.stock) mismatches.push({ productId: String(p._id), title: p.title, size: s.size, stock: s.stock, ledger: balance });
    }
  }
  log.debug({ variantsChecked, mismatches: mismatches.length }, 'Reconcile: done');
  return { ok: mismatches.length === 0, variantsChecked, mismatches };
}

async function restock(items: StockLine[], type: 'RELEASE' | 'RETURN', orderId: string, actor: string, note: string, session: Session) {
  const toRecord: NewMovement[] = [];
  for (const item of items) {
    // A variant deleted since the sale cannot take stock back; nothing is recorded for it.
    if (await stock.increment(item.productId, item.size, item.qty, session)) {
      toRecord.push(movement(item, type, item.qty, orderId, actor, note));
    } else {
      log.debug({ orderId, productId: item.productId, size: item.size }, 'Restock: skipped, the variant no longer exists');
    }
  }
  await record(toRecord, session);
}

/** Appends to the ledger and, in the same transaction, tells read models which products' stock moved. */
async function record(toRecord: NewMovement[], session: Session): Promise<void> {
  await ledger.append(toRecord, session);
  const productIds = [...new Set(toRecord.filter(m => m.delta !== 0).map(m => m.productId))];
  if (productIds.length) {
    log.debug({ productIds }, 'Outbox: queueing StockChanged for these products');
    await outbox().append([domainEvent('StockChanged', productIds[0], { productIds })], session);
  }
}

function toLine(i: { productId: unknown; size: string; qty: number }): StockLine {
  return { productId: String(i.productId), size: i.size, qty: i.qty };
}

function movement(
  item: StockLine,
  type: NewMovement['type'],
  delta: number,
  orderId: string | undefined,
  actor: string,
  note?: string,
): NewMovement {
  return {
    productId: item.productId,
    size: item.size,
    type,
    qty: item.qty,
    delta,
    actor,
    ...(orderId && { orderId }),
    ...(note && { note }),
  };
}
