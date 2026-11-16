import { lineKey } from '@storefront/contracts';
import { isValidObjectId } from 'mongoose';
import { ConflictError, NotFoundError } from '../../core/errors';
import { domainEvent, type StockLine } from '../../core/events/domain-events';
import { KeyedMutex } from '../../core/persistence/keyed-mutex';
import type { Session } from '../../core/persistence/transaction';
import type { OutboxStore } from '../../core/events/outbox.store';
import type { ProductRepository } from '../catalog/product.repository';
import type { InventoryMovementRepository, NewMovement, StockReservationRepository } from './inventory.repository';
import { openingBalance } from './opening-balances';

interface ReservableLine extends StockLine {
  title: string;
}

/** Units in stock for one size of a product; undefined when the product or the size does not exist. */
export const stockOf = (product: { sizes: ReadonlyArray<{ size: string; stock: number }> } | null | undefined, size: string) =>
  product?.sizes.find(s => s.size === size)?.stock;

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

interface ReconciliationMismatch {
  productId: string;
  title: string;
  size: string;
  stock: number;
  ledger: number;
}

interface ReconciliationReport {
  ok: boolean;
  variantsChecked: number;
  mismatches: ReconciliationMismatch[];
}

/** Expired reservations handled per sweep; the next sweep picks up the rest. */
const EXPIRED_BATCH = 100;

/** Owns every change to sellable stock and records each one in the append-only ledger. */
export class InventoryService {
  constructor(
    private readonly products: ProductRepository,
    private readonly movements: InventoryMovementRepository,
    private readonly reservations: StockReservationRepository,
    private readonly outbox: OutboxStore,
  ) {}

  private readonly variantLocks = new KeyedMutex();

  /**
   * Runs a checkout for these lines once no other checkout in this process is working on the same
   * variants, so they queue here instead of aborting each other in MongoDB. A sold-out variant is
   * refused before the checkout opens a transaction; `reserve` inside it remains the authoritative check.
   */
  async whileAvailable<T>(lines: readonly StockLine[], checkout: () => Promise<T>): Promise<T> {
    return this.variantLocks.run(lines.map(lineKey), async () => {
      await this.assertAvailable(lines);
      return checkout();
    });
  }

  /** Unknown products and sizes are let through: pricing rejects them with a clearer message. */
  private async assertAvailable(lines: readonly StockLine[]): Promise<void> {
    for (const line of lines) {
      if (!isValidObjectId(line.productId)) continue;
      const product = await this.products.findStockLevels(line.productId);
      const stock = stockOf(product, line.size);
      if (product && stock !== undefined && stock < line.qty) {
        throw new InsufficientStockError(line.productId, line.size, stock, product.title);
      }
    }
  }

  /** Takes stock for an order (all-or-nothing within the caller's transaction) and holds it until `expiresAt`. */
  async reserve(orderId: string, lines: readonly ReservableLine[], expiresAt: Date, actor: string, session: Session): Promise<void> {
    for (const line of lines) {
      if (!(await this.products.tryDecrementStock(line.productId, line.size, line.qty, session))) {
        const available = stockOf(await this.products.findStockLevels(line.productId, session), line.size) ?? 0;
        throw new InsufficientStockError(line.productId, line.size, available, line.title);
      }
    }
    const items = lines.map(({ productId, size, qty }) => ({ productId, size, qty }));
    await this.reservations.create({ orderId, items, expiresAt }, session);
    await this.record(
      items.map(i => this.movement(i, 'RESERVE', -i.qty, orderId, actor)),
      session,
    );
  }

  /** Converts an active reservation into a sale. Returns false if there was no active reservation to commit. */
  async commit(orderId: string, actor: string, session: Session): Promise<boolean> {
    const reservation = await this.reservations.transition(orderId, 'active', 'committed', session);
    if (!reservation) return false;
    await this.record(
      reservation.items.map(i => this.movement(this.line(i), 'SALE', 0, orderId, actor)),
      session,
    );
    return true;
  }

  /** Returns reserved-but-unpaid units to stock. Idempotent: only an active reservation is released. */
  async release(orderId: string, actor: string, note: string, session: Session): Promise<boolean> {
    const reservation = await this.reservations.transition(orderId, 'active', 'released', session);
    if (!reservation) return false;
    await this.restock(
      reservation.items.map(i => this.line(i)),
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
  async restockRefund(
    orderId: string,
    lines: readonly StockLine[],
    refund: { shipped: boolean; actor: string; note: string },
    session: Session,
  ): Promise<boolean> {
    const reservation = await this.reservations.findByOrder(orderId, session);
    if (!reservation || (reservation.status !== 'committed' && reservation.status !== 'partially_returned')) return false;
    const items = reservation.items.map(i => ({ ...this.line(i), returnedQty: i.returnedQty ?? 0 }));
    for (const line of lines) {
      const item = items.find(i => i.productId === line.productId && i.size === line.size);
      if (!item || item.returnedQty + line.qty > item.qty) {
        throw new ConflictError(`Cannot return ${line.qty} of ${line.productId} (${line.size}) for order ${orderId}`);
      }
      item.returnedQty += line.qty;
    }
    const next = items.every(i => i.returnedQty >= i.qty) ? 'returned' : 'partially_returned';
    if (!(await this.reservations.recordReturns(orderId, reservation.status, items, next, session))) {
      throw new ConflictError(`Stock for order ${orderId} was returned concurrently, please retry`);
    }
    await this.restock(
      lines.map(({ productId, size, qty }) => ({ productId, size, qty })),
      refund.shipped ? 'RETURN' : 'RELEASE',
      orderId,
      refund.actor,
      refund.note,
      session,
    );
    return true;
  }

  /** Orders whose stock is still held although their payment window has closed, oldest first. */
  expiredReservations(now: Date): Promise<string[]> {
    return this.reservations.expiredOrderIds(now, EXPIRED_BATCH);
  }

  async recordOpeningStock(
    productId: string,
    sizes: Array<{ size: string; stock: number }>,
    actor: string,
    session: Session,
  ): Promise<void> {
    await this.record(
      sizes.filter(s => s.stock !== 0).map(s => openingBalance(productId, s.size, s.stock, actor)),
      session,
    );
  }

  /**
   * Applies absolute stock levels from an admin edit as ADJUST movements against the current levels.
   * Must run in a transaction so a concurrent checkout either commits first or retries after this one.
   */
  async setStockLevels(productId: string, sizes: Array<{ size: string; stock: number }>, actor: string, session: Session): Promise<void> {
    const current = await this.products.findStockLevels(productId, session);
    if (!current) throw new NotFoundError('Product not found');
    const before = new Map(current.sizes.map(s => [s.size, s.stock]));
    const after = new Map(sizes.map(s => [s.size, s.stock]));
    const movements: NewMovement[] = [];
    for (const size of new Set([...before.keys(), ...after.keys()])) {
      const delta = (after.get(size) ?? 0) - (before.get(size) ?? 0);
      if (delta === 0) continue;
      const note = !after.has(size) ? 'Size removed' : !before.has(size) ? 'Size added' : 'Manual stock edit';
      movements.push(this.movement({ productId, size, qty: Math.abs(delta) }, 'ADJUST', delta, undefined, actor, note));
    }
    await this.record(movements, session);
  }

  /** Proves the ledger and the stock counters agree: for every variant, sum(delta) must equal stock. */
  async reconcile(): Promise<ReconciliationReport> {
    const [balances, products] = await Promise.all([this.movements.balances(), this.products.allStockLevels()]);
    const ledger = new Map(balances.map(b => [lineKey(b), b.balance]));
    const mismatches: ReconciliationMismatch[] = [];
    let variantsChecked = 0;
    for (const p of products) {
      for (const s of p.sizes) {
        variantsChecked++;
        const balance = ledger.get(lineKey({ productId: String(p._id), size: s.size })) ?? 0;
        if (balance !== s.stock)
          mismatches.push({ productId: String(p._id), title: p.title, size: s.size, stock: s.stock, ledger: balance });
      }
    }
    return { ok: mismatches.length === 0, variantsChecked, mismatches };
  }

  private async restock(items: StockLine[], type: 'RELEASE' | 'RETURN', orderId: string, actor: string, note: string, session: Session) {
    const movements: NewMovement[] = [];
    for (const item of items) {
      // A variant deleted since the sale cannot take stock back; nothing is recorded for it.
      if (await this.products.incrementStock(item.productId, item.size, item.qty, session)) {
        movements.push(this.movement(item, type, item.qty, orderId, actor, note));
      }
    }
    await this.record(movements, session);
  }

  /** Appends to the ledger and, in the same transaction, tells read models which products' stock moved. */
  private async record(movements: NewMovement[], session: Session): Promise<void> {
    await this.movements.append(movements, session);
    const productIds = [...new Set(movements.filter(m => m.delta !== 0).map(m => m.productId))];
    if (productIds.length) await this.outbox.append([domainEvent('StockChanged', productIds[0], { productIds })], session);
  }

  private line(i: { productId: unknown; size: string; qty: number }): StockLine {
    return { productId: String(i.productId), size: i.size, qty: i.qty };
  }

  private movement(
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
}
