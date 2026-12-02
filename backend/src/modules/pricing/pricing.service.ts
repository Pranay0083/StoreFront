import {
  ERROR_CODES,
  lineKey,
  normalizePromoCode,
  type AppliedPromotion,
  type CustomerSegment,
  type PaymentMethod,
  type PriceBreakdown,
  type PriceQuote,
  type PricingItem,
  firstSizeInStock,
} from '@storefront/contracts';
import { randomUUID } from 'node:crypto';
import { canonicalHash } from '../../core/crypto';
import { AppError, BadRequestError, ForbiddenError } from '../../core/errors';
import { moduleLogger } from '../../core/logger';
import type { Session } from '../../core/persistence/transaction';
import { observeQuote } from '../operations/business-metrics';
import { completedOrderCount } from '../orders/order-queries';
import { type CustomerProfile, GUEST, type PricingLine, SEGMENT_PROFILES } from './domain/pricing-line';
import { CompiledPromotion } from './domain/promotion';
import { priceCart } from './domain/promotion-engine';
import * as catalog from './pricing-catalog';
import type { CatalogProduct } from './pricing-catalog';
import * as redemptions from './promotion-redemption.repository';
import { promotionCache } from './promotion.cache';
import * as promotions from './promotion.repository';
import { toDefinition } from './promotion.repository';
import * as quotes from './quote.repository';

/*
 * The contract checkout and the read models depend on: price or quote a cart, verify the quote when
 * the order is placed, and count (or give back) the promotion uses an order made.
 */

const log = moduleLogger('pricing');

interface PricingCart {
  items: readonly PricingItem[];
  codes?: readonly string[];
  paymentMethod?: PaymentMethod;
}

interface PricingCaller {
  userId?: string;
}

interface RedemptionOwner {
  orderId: string;
  userId: string;
}

/** Prices a cart as someone else would see it, e.g. an admin simulation or a storefront worked example. */
interface PriceOverrides {
  /** Price for this kind of customer instead of the caller. */
  segment?: CustomerSegment;
  now?: Date;
  /** Draft promotions apply as if they were active. */
  includeDrafts?: boolean;
}

class QuoteExpiredError extends AppError {
  constructor() {
    super(410, 'This price quote has expired. Please review your cart again.', undefined, ERROR_CODES.QUOTE_EXPIRED);
  }
}

class PriceChangedError extends AppError {
  constructor() {
    super(409, 'Prices or offers changed since you were quoted. Please review your cart.', undefined, ERROR_CODES.PRICE_CHANGED);
  }
}

class QuoteMismatchError extends AppError {
  constructor() {
    super(409, 'Your cart changed since this price was quoted', undefined, ERROR_CODES.QUOTE_CART_MISMATCH);
  }
}

class PromotionExhaustedError extends AppError {
  constructor(name: string) {
    super(409, `"${name}" has just been fully redeemed. Please review your cart.`, undefined, ERROR_CODES.PROMOTION_EXHAUSTED);
  }
}

const QUOTE_TTL_MS = 10 * 60 * 1000;
const POOL_SIZE = 12;
const MAX_UNITS_FOR_SUGGESTIONS = 30;

/** Merges duplicate variants and sorts lines so the same cart always prices (and hashes) identically. */
function normalizeItems(items: readonly PricingItem[]): PricingItem[] {
  const merged = new Map<string, PricingItem>();
  for (const item of items) {
    const key = lineKey(item);
    const prev = merged.get(key);
    merged.set(key, { ...item, qty: (prev?.qty ?? 0) + item.qty });
  }
  return [...merged.values()].sort((a, b) => a.productId.localeCompare(b.productId) || a.size.localeCompare(b.size));
}

/** Not every caller comes through the HTTP schema that normalises codes. */
const normalizeCodes = (codes: readonly string[] = []): string[] => [...new Set(codes.map(normalizePromoCode).filter(Boolean))].sort();

function hashCart(cart: PricingCart, caller: PricingCaller): string {
  return canonicalHash({
    items: normalizeItems(cart.items)
      .map(i => [i.productId, i.size, i.qty])
      .sort(),
    codes: normalizeCodes(cart.codes),
    paymentMethod: cart.paymentMethod ?? null,
    userId: caller.userId ?? null,
  });
}

/** Hash of everything that affects what the customer pays (not explanations or suggestions). */
function hashBreakdown(b: PriceBreakdown): string {
  return canonicalHash({
    lines: b.lines.map(l => ({
      productId: l.productId,
      size: l.size,
      qty: l.qty,
      unitPrice: l.unitPrice,
      markdownPerUnit: l.markdownPerUnit,
      discounts: l.discounts,
      lineTotal: l.lineTotal,
    })),
    applied: b.applied.map(a => ({ id: a.promotionId, version: a.version, amount: a.amount, times: a.times, stage: a.stage })),
    shipping: b.shipping,
    shippingDiscount: b.shippingDiscount,
    total: b.total,
  });
}

const toLine = (p: CatalogProduct, size: { size: string; stock: number }, qty: number): PricingLine => ({
  productId: p.id,
  slug: p.slug,
  title: p.title,
  ...(p.image && { image: p.image }),
  category: p.category,
  size: size.size,
  qty,
  unitPrice: p.price,
  stock: size.stock,
  productCreatedAt: p.createdAt,
});

/** Prices a cart server-side without issuing a quote. Every pricing run (quotes, verification, simulations, offer examples) is timed here. */
export async function price(cart: PricingCart, caller: PricingCaller, overrides: PriceOverrides = {}): Promise<PriceBreakdown> {
  const started = performance.now();
  const codes = normalizeCodes(cart.codes);
  log.debug(
    { items: cart.items.length, codes, userId: caller.userId ?? null, ...overrides },
    'Price: got the cart, loading its products and the promotions that could apply',
  );
  const lines = await hydrate(cart.items);
  const customer = overrides.segment ? SEGMENT_PROFILES[overrides.segment] : await customerProfile(caller.userId);
  const candidates = overrides.includeDrafts ? await activeAndDrafts() : (await promotionCache().index()).candidatesFor(lines, codes);
  const suggestionPool = await suggestionPoolFor(candidates, lines);
  log.debug(
    { lines: lines.length, candidates: candidates.length, suggestionPool: suggestionPool.length, customer },
    'Price: running the optimizer over the candidate promotions',
  );
  const breakdown = priceCart(
    { lines, customer, paymentMethod: cart.paymentMethod, codes, now: overrides.now ?? new Date(), suggestionPool },
    candidates,
  );
  const durationMs = performance.now() - started;
  observeQuote(breakdown.optimizer, durationMs);
  log.debug(
    {
      total: breakdown.total,
      savings: breakdown.totalSavings,
      applied: breakdown.applied.map(a => a.name),
      rejectedCodes: breakdown.rejectedCodes.map(r => r.code),
      strategy: breakdown.optimizer.strategy,
      nodesExplored: breakdown.optimizer.nodesExplored,
      durationMs: Math.round(durationMs),
    },
    'Price: done',
  );
  return breakdown;
}

export async function quote(cart: PricingCart, caller: PricingCaller): Promise<PriceQuote> {
  const breakdown = await price(cart, caller);
  const quoteId = randomUUID();
  const contentHash = hashBreakdown(breakdown);
  const expiresAt = new Date(Date.now() + QUOTE_TTL_MS);
  log.debug({ quoteId, total: breakdown.total, expiresAt }, 'Quote: priced the cart, storing the quote for checkout to verify');
  await quotes.create({
    _id: quoteId,
    userId: caller.userId ?? null,
    cartHash: hashCart(cart, caller),
    contentHash,
    breakdown,
    expiresAt,
  });
  return { quoteId, contentHash, expiresAt: expiresAt.toISOString(), breakdown };
}

/** Re-prices the cart and returns the breakdown only if it still matches the quote. */
export async function verifyQuote(quoteId: string, cart: PricingCart, caller: PricingCaller): Promise<PriceBreakdown> {
  log.debug({ quoteId, userId: caller.userId ?? null }, 'Verify quote: checking the quote against the cart being ordered');
  const stored = await quotes.findById(quoteId);
  if (!stored || stored.expiresAt <= new Date()) {
    log.debug({ quoteId, found: !!stored }, 'Verify quote: rejected, the quote is unknown or expired');
    throw new QuoteExpiredError();
  }
  if (stored.userId !== (caller.userId ?? null)) {
    log.debug({ quoteId }, 'Verify quote: rejected, the quote belongs to a different customer');
    throw new ForbiddenError('This quote belongs to a different customer');
  }
  if (stored.cartHash !== hashCart(cart, caller)) {
    log.debug({ quoteId }, 'Verify quote: rejected, the cart changed since the quote');
    throw new QuoteMismatchError();
  }
  const fresh = await price(cart, caller);
  if (hashBreakdown(fresh) !== stored.contentHash) {
    log.debug(
      { quoteId, quoted: stored.breakdown.total, now: fresh.total },
      'Verify quote: rejected, prices or offers changed since the quote',
    );
    throw new PriceChangedError();
  }
  log.debug({ quoteId, total: fresh.total }, 'Verify quote: the price still matches');
  return fresh;
}

/** Counts one use of every applied promotion for an order inside the caller's transaction; all-or-nothing against usage limits. */
export async function redeem(owner: RedemptionOwner, applied: readonly AppliedPromotion[], session: Session): Promise<void> {
  if (!applied.length) return;
  log.debug({ orderId: owner.orderId, promotions: applied.map(p => p.promotionId) }, 'Redeem: counting one use of each applied promotion');
  for (const promo of applied) {
    if (!(await promotions.tryRedeem(promo.promotionId, session))) {
      log.debug({ orderId: owner.orderId, promotionId: promo.promotionId }, 'Redeem: rejected, the promotion has just been used up');
      promotionCache().invalidate();
      throw new PromotionExhaustedError(promo.name);
    }
  }
  await redemptions.record(
    {
      ...owner,
      promotions: applied.map(p => ({
        promotionId: p.promotionId,
        version: p.version,
        name: p.name,
        amount: p.amount,
        ...(p.code && { code: p.code }),
      })),
    },
    session,
  );
}

/** Gives an order's promotion uses back. Idempotent per order; returns false when there was nothing to release. */
export async function release(orderId: string, session: Session): Promise<boolean> {
  log.debug({ orderId }, 'Release: giving the order’s promotion uses back');
  const released = await redemptions.release(orderId, session);
  if (!released) {
    log.debug({ orderId }, 'Release: nothing to do, the order used no promotions or they were already given back');
    return false;
  }
  for (const p of released.promotions) await promotions.releaseRedemption(String(p.promotionId), session);
  promotionCache().invalidate();
  log.debug({ orderId, promotions: released.promotions.length }, 'Release: done');
  return true;
}

async function hydrate(items: readonly PricingItem[]): Promise<PricingLine[]> {
  const normalized = normalizeItems(items);
  const products = new Map((await catalog.findByIds([...new Set(normalized.map(i => i.productId))])).map(p => [p.id, p]));
  return normalized.map(item => {
    const product = products.get(item.productId);
    if (!product) {
      log.debug({ productId: item.productId }, 'Price: rejected, the product does not exist');
      throw new BadRequestError(`Product not found: ${item.productId}`);
    }
    const variant = product.sizes.find(s => s.size === item.size);
    if (!variant) {
      log.debug({ productId: item.productId, size: item.size }, 'Price: rejected, the product has no such size');
      throw new BadRequestError(`Size ${item.size} not available for ${product.title}`);
    }
    return toLine(product, variant, item.qty);
  });
}

async function customerProfile(userId?: string): Promise<CustomerProfile> {
  if (!userId) return GUEST;
  return { signedIn: true, isFirstOrder: (await completedOrderCount(userId)) === 0 };
}

async function activeAndDrafts(): Promise<CompiledPromotion[]> {
  log.debug('Price: including draft promotions as if they were active');
  const records = await promotions.findByStatuses(['active', 'draft']);
  return records.map(r => new CompiledPromotion({ ...toDefinition(r), status: 'active' })).sort(CompiledPromotion.compare);
}

/** Catalog pieces outside the cart that an "add one more" suggestion may recommend. */
async function suggestionPoolFor(candidates: readonly CompiledPromotion[], lines: readonly PricingLine[]): Promise<PricingLine[]> {
  if (lines.reduce((s, l) => s + l.qty, 0) > MAX_UNITS_FOR_SUGGESTIONS) return [];
  const selectors = candidates.flatMap(p => p.consumingAction()?.selectors() ?? []);
  if (!selectors.length) return [];
  const pieces = await catalog.findMatching(selectors, POOL_SIZE);
  return pieces
    .filter(p => !lines.some(l => l.productId === p.id))
    .flatMap(p => {
      const size = firstSizeInStock(p);
      return size ? [toLine(p, size, 1)] : [];
    });
}
