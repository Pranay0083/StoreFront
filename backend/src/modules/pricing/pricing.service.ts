import {
  ERROR_CODES,
  lineKey,
  type AppliedPromotion,
  type CustomerSegment,
  type PaymentMethod,
  type PriceBreakdown,
  type PriceQuote,
  type PricingItem,
} from '@storefront/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { AppError, BadRequestError, ForbiddenError } from '../../core/errors';
import type { Session } from '../../core/persistence/transaction';
import { firstSizeInStock } from '../inventory/stock';
import { type CustomerProfile, GUEST, type PricingLine, SEGMENT_PROFILES } from './domain/pricing-line';
import { CompiledPromotion } from './domain/promotion';
import { PromotionEngine } from './domain/promotion-engine';
import type { CatalogProduct, CustomerHistory, PricingCatalog } from './pricing.ports';
import type { PromotionCache } from './promotion.cache';
import type { PromotionRedemptionRepository } from './promotion-redemption.model';
import { type PromotionRepository, toDefinition } from './promotion.repository';
import type { QuoteRepository } from './quote.model';

export interface PricingMetrics {
  observeQuote(report: { strategy: string; nodesExplored: number }, durationMs: number): void;
}

export interface PricingCart {
  items: readonly PricingItem[];
  codes?: readonly string[];
  paymentMethod?: PaymentMethod;
}

export interface PricingCaller {
  userId?: string;
}

export interface RedemptionOwner {
  orderId: string;
  userId: string;
}

/** Prices a cart as someone else would see it, e.g. an admin simulation or a storefront worked example. */
export interface PriceOverrides {
  /** Price for this kind of customer instead of the caller. */
  segment?: CustomerSegment;
  now?: Date;
  /** Draft promotions apply as if they were active. */
  includeDrafts?: boolean;
}

/** The contract checkout and the read models depend on: price or quote a cart, then verify the quote when the order is placed. */
export interface PricingEngine {
  /** Prices a cart server-side without issuing a quote. */
  price(cart: PricingCart, caller: PricingCaller, overrides?: PriceOverrides): Promise<PriceBreakdown>;
  quote(cart: PricingCart, caller: PricingCaller): Promise<PriceQuote>;
  /** Re-prices the cart and returns the breakdown only if it still matches the quote. */
  verifyQuote(quoteId: string, cart: PricingCart, caller: PricingCaller): Promise<PriceBreakdown>;
  /** Counts one use of every applied promotion for an order inside the caller's transaction; all-or-nothing against usage limits. */
  redeem(owner: RedemptionOwner, applied: readonly AppliedPromotion[], session: Session): Promise<void>;
  /** Gives an order's promotion uses back. Idempotent per order; returns false when there was nothing to release. */
  release(orderId: string, session: Session): Promise<boolean>;
}

export class QuoteExpiredError extends AppError {
  constructor() {
    super(410, 'This price quote has expired. Please review your cart again.', undefined, ERROR_CODES.QUOTE_EXPIRED);
  }
}

export class PriceChangedError extends AppError {
  constructor() {
    super(409, 'Prices or offers changed since you were quoted. Please review your cart.', undefined, ERROR_CODES.PRICE_CHANGED);
  }
}

export class QuoteMismatchError extends AppError {
  constructor() {
    super(409, 'Your cart changed since this price was quoted', undefined, ERROR_CODES.QUOTE_CART_MISMATCH);
  }
}

export class PromotionExhaustedError extends AppError {
  constructor(name: string) {
    super(409, `"${name}" has just been fully redeemed. Please review your cart.`, undefined, ERROR_CODES.PROMOTION_EXHAUSTED);
  }
}

const QUOTE_TTL_MS = 10 * 60 * 1000;
const POOL_SIZE = 12;
const MAX_UNITS_FOR_SUGGESTIONS = 30;

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(k => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
};
const sha256 = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(sortKeys(value)))
    .digest('hex');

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

/** Codes are case-insensitive; not every caller comes through the HTTP schema that upper-cases them. */
const normalizeCodes = (codes: readonly string[] = []): string[] =>
  [...new Set(codes.map(c => c.trim().toUpperCase()).filter(Boolean))].sort();

function hashCart(cart: PricingCart, caller: PricingCaller): string {
  return sha256({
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
  return sha256({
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

export class PricingService implements PricingEngine {
  private readonly engine = new PromotionEngine();

  constructor(
    private readonly catalog: PricingCatalog,
    private readonly history: CustomerHistory,
    private readonly cache: PromotionCache,
    private readonly promotions: PromotionRepository,
    private readonly quotes: QuoteRepository,
    private readonly redemptions: PromotionRedemptionRepository,
    private readonly metrics: PricingMetrics,
  ) {}

  /** Every pricing run (quotes, quote verification, simulations, offer examples) is timed here. */
  async price(cart: PricingCart, caller: PricingCaller, overrides: PriceOverrides = {}): Promise<PriceBreakdown> {
    const started = performance.now();
    const lines = await this.hydrate(cart.items);
    const codes = normalizeCodes(cart.codes);
    const customer = overrides.segment ? SEGMENT_PROFILES[overrides.segment] : await this.customerProfile(caller.userId);
    const promotions = overrides.includeDrafts ? await this.activeAndDrafts() : (await this.cache.index()).candidatesFor(lines, codes);
    const suggestionPool = await this.suggestionPool(promotions, lines);
    const breakdown = this.engine.price(
      { lines, customer, paymentMethod: cart.paymentMethod, codes, now: overrides.now ?? new Date(), suggestionPool },
      promotions,
    );
    this.metrics.observeQuote(breakdown.optimizer, performance.now() - started);
    return breakdown;
  }

  async quote(cart: PricingCart, caller: PricingCaller): Promise<PriceQuote> {
    const breakdown = await this.price(cart, caller);
    const quoteId = randomUUID();
    const contentHash = hashBreakdown(breakdown);
    const expiresAt = new Date(Date.now() + QUOTE_TTL_MS);
    await this.quotes.create({
      _id: quoteId,
      userId: caller.userId ?? null,
      cartHash: hashCart(cart, caller),
      contentHash,
      breakdown,
      expiresAt,
    });
    return { quoteId, contentHash, expiresAt: expiresAt.toISOString(), breakdown };
  }

  async verifyQuote(quoteId: string, cart: PricingCart, caller: PricingCaller): Promise<PriceBreakdown> {
    const stored = await this.quotes.findById(quoteId);
    if (!stored || stored.expiresAt <= new Date()) throw new QuoteExpiredError();
    if (stored.userId !== (caller.userId ?? null)) throw new ForbiddenError('This quote belongs to a different customer');
    if (stored.cartHash !== hashCart(cart, caller)) throw new QuoteMismatchError();
    const fresh = await this.price(cart, caller);
    if (hashBreakdown(fresh) !== stored.contentHash) throw new PriceChangedError();
    return fresh;
  }

  async redeem(owner: RedemptionOwner, applied: readonly AppliedPromotion[], session: Session): Promise<void> {
    if (!applied.length) return;
    for (const promo of applied) {
      if (!(await this.promotions.tryRedeem(promo.promotionId, session))) {
        this.cache.invalidate();
        throw new PromotionExhaustedError(promo.name);
      }
    }
    await this.redemptions.record(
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

  async release(orderId: string, session: Session): Promise<boolean> {
    const released = await this.redemptions.release(orderId, session);
    if (!released) return false;
    for (const p of released.promotions) await this.promotions.releaseRedemption(String(p.promotionId), session);
    this.cache.invalidate();
    return true;
  }

  private async hydrate(items: readonly PricingItem[]): Promise<PricingLine[]> {
    const normalized = normalizeItems(items);
    const products = new Map((await this.catalog.findByIds([...new Set(normalized.map(i => i.productId))])).map(p => [p.id, p]));
    return normalized.map(item => {
      const product = products.get(item.productId);
      if (!product) throw new BadRequestError(`Product not found: ${item.productId}`);
      const variant = product.sizes.find(s => s.size === item.size);
      if (!variant) throw new BadRequestError(`Size ${item.size} not available for ${product.title}`);
      return toLine(product, variant, item.qty);
    });
  }

  private async customerProfile(userId?: string): Promise<CustomerProfile> {
    if (!userId) return GUEST;
    return { signedIn: true, isFirstOrder: (await this.history.completedOrderCount(userId)) === 0 };
  }

  private async activeAndDrafts(): Promise<CompiledPromotion[]> {
    const records = await this.promotions.findByStatuses(['active', 'draft']);
    return records.map(r => new CompiledPromotion({ ...toDefinition(r), status: 'active' })).sort(CompiledPromotion.compare);
  }

  private async suggestionPool(promotions: readonly CompiledPromotion[], lines: readonly PricingLine[]): Promise<PricingLine[]> {
    if (lines.reduce((s, l) => s + l.qty, 0) > MAX_UNITS_FOR_SUGGESTIONS) return [];
    const selectors = promotions.flatMap(p => p.consumingAction()?.selectors() ?? []);
    if (!selectors.length) return [];
    const products = await this.catalog.findMatching(selectors, POOL_SIZE);
    return products
      .filter(p => !lines.some(l => l.productId === p.id))
      .flatMap(p => {
        const size = firstSizeInStock(p);
        return size ? [toLine(p, size, 1)] : [];
      });
  }
}
