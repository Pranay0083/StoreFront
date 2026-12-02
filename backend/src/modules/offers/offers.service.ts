import {
  isConsumingAction,
  isMarkdownAction,
  OFFER_KINDS,
  offerKindOf,
  shippingCharged,
  type ActionSpec,
  type BundleOffer,
  type CustomerSegment,
  type Offer,
  type OfferExample,
  type OfferProduct,
  type OffersResponse,
  type PriceBreakdown,
  type ProductSelector,
} from '@storefront/contracts';
import { cacheNamespace } from '../../core/cache/cache';
import { NotFoundError } from '../../core/errors';
import type { EventBus } from '../../core/events/event-bus';
import { moduleLogger } from '../../core/logger';
import { clearanceEligibility, describeTierReward } from '../pricing/domain/actions';
import { matchesSelector } from '../pricing/domain/selector';
import * as catalog from '../pricing/pricing-catalog';
import type { CatalogProduct, PieceQuery } from '../pricing/pricing-catalog';
import * as pricing from '../pricing/pricing.service';
import { promotionCache, type LivePromotion } from '../pricing/promotion.cache';
import { bundleCarts, type ExampleCart, inStockPiece, multiUnitCarts, repeatCart, singleCarts, toItems, toPiece } from './offer-examples';
import { minSpendOf, offerHeadline, offerTerms, paymentMethodOf, percentOffOf, segmentOf } from './offer-words';

const MAX_PIECES = 48;
const SLOT_CANDIDATES = 6;
const POOL = 12;
/** A safety net only: events and the next scheduled change already drop the read model. */
const TTL_SECONDS = 300;

const log = moduleLogger('offers');
const cache = cacheNamespace('offers', TTL_SECONDS);

const unique = (products: readonly CatalogProduct[]) => [...new Map(products.map(p => [p.id, p])).values()];

/*
 * The public offers read model: every promotion that is live right now and advertised, with the
 * in-stock pieces it applies to and a worked example priced by the real pricing service, so the
 * saving a shopper reads on the home page is the saving the bag then gives. Cached in the shared
 * cache; any promotion, product or stock event drops it, and it expires on its own at the next
 * scheduled start or stop.
 */

export async function live(): Promise<OffersResponse> {
  log.debug('Live: reading the offers read model (cached)');
  const cached = await cache().getOrLoad('live', () => build());
  if (!cached.nextChangeAt || new Date(cached.nextChangeAt) > new Date()) return cached;
  log.debug({ nextChangeAt: cached.nextChangeAt }, 'Live: a scheduled start or stop has passed since it was built, rebuilding');
  await invalidate();
  return cache().getOrLoad('live', () => build());
}

export function invalidate(): Promise<void> {
  log.debug('Cache: dropping the offers read model');
  return cache().invalidate();
}

/** Promotions, products and stock all change what is on offer. */
export function registerOffersHandlers(bus: EventBus): void {
  const drop = async () => invalidate();
  bus.subscribe('PromotionChanged', 'offers.cache-invalidate-promotion', drop);
  bus.subscribe('ProductChanged', 'offers.cache-invalidate-product', drop);
  bus.subscribe('StockChanged', 'offers.cache-invalidate-stock', drop);
}

export async function build(now = new Date()): Promise<OffersResponse> {
  const { promotions, nextChangeAt } = await promotionCache().liveAt(now);
  const advertised = promotions.filter(p => p.showOnStorefront);
  log.debug({ live: promotions.length, advertised: advertised.length }, 'Build: turning the advertised live promotions into offers');
  const offers = (
    await Promise.all(
      advertised.map(p =>
        toOffer(p, now).catch(err => {
          log.warn({ err, promotionId: p.id }, 'Could not build the storefront offer');
          return undefined;
        }),
      ),
    )
  ).filter((o): o is Offer => Boolean(o));
  offers.sort((a, b) => OFFER_KINDS.indexOf(a.kind) - OFFER_KINDS.indexOf(b.kind));
  log.debug({ offers: offers.length, nextChangeAt: nextChangeAt ?? null }, 'Build: done');
  return { offers, generatedAt: now.toISOString(), ...(nextChangeAt && { nextChangeAt: nextChangeAt.toISOString() }) };
}

/** The automatic bundles and multi-buys a product page can advertise, each priced by the engine on a bag with that product. */
export async function bundlesForProduct(productId: string): Promise<BundleOffer[]> {
  log.debug({ productId }, 'Bundles: finding the automatic offers this product can complete');
  const [product] = await catalog.findByIds([productId]);
  if (!product) throw new NotFoundError('Product not found');
  const { promotions } = await promotionCache().liveAt(new Date());
  const offers = await Promise.all(promotions.filter(p => p.showOnStorefront && p.activation === 'auto').map(p => bundleWith(p, product)));
  const found = offers.filter((o): o is BundleOffer => Boolean(o));
  log.debug({ productId, bundles: found.length }, 'Bundles: done');
  return found;
}

async function bundleWith(promo: LivePromotion, product: CatalogProduct): Promise<BundleOffer | undefined> {
  const found = await example(promo, await bagsWith(promo.action, product));
  if (!found) return undefined;
  return {
    promotionId: promo.id,
    name: promo.name,
    description: promo.description,
    actionType: promo.action.type,
    summary: promo.summary,
    ...(promo.action.type === 'fixedBundle' && {
      components: found.lines.flatMap(l =>
        Array.from({ length: l.qty }, () => ({
          productId: l.productId,
          slug: l.slug,
          title: l.title,
          ...(l.image && { image: l.image }),
          price: l.price,
        })),
      ),
    }),
    bundlePrice: found.total,
    listPrice: found.listTotal,
    savings: found.saving,
  };
}

/** Bags that include `product` and could complete the action once. */
async function bagsWith(action: ActionSpec, product: CatalogProduct): Promise<ExampleCart[]> {
  const selectable = { productId: product.id, slug: product.slug, category: product.category };
  switch (action.type) {
    case 'fixedBundle': {
      const own = action.components.findIndex(c => matchesSelector(c.selector, selectable));
      if (own < 0) return [];
      const slots = await Promise.all(
        action.components.map(async (c, i) => ({
          qty: c.qty,
          products: i === own ? [product] : (await matching(c.selector, SLOT_CANDIDATES)).filter(p => p.id !== product.id),
        })),
      );
      return bundleCarts(slots, action.price);
    }
    case 'mixAndMatch':
      return matchesSelector(action.selector, selectable) ? repeatCart(product, action.quantity) : [];
    case 'buyXGetY':
      return matchesSelector(action.selector, selectable) ? repeatCart(product, action.buyQty + action.getQty) : [];
    case 'tiered':
    case 'percentOff':
    case 'flatOff':
    case 'freeShipping':
    case 'markdown':
    case 'clearance':
      return [];
  }
}

async function toOffer(promo: LivePromotion, now: Date): Promise<Offer | undefined> {
  const { action } = promo;
  const minSpend = minSpendOf(promo.conditions);
  const { pieces, carts } = await candidates(action, now, minSpend);
  const consuming = isConsumingAction(action.type);
  if ((consuming || isMarkdownAction(action.type)) && !pieces.length) {
    log.debug({ promotionId: promo.id }, 'Build: skipped, none of its pieces is in stock');
    return undefined;
  }

  const found = await example(promo, carts);
  // A bundle nobody can buy right now (no set in stock that the optimizer would apply) is not advertised.
  if (consuming && !found) {
    log.debug({ promotionId: promo.id }, 'Build: skipped, no bag in stock gets this offer applied');
    return undefined;
  }

  const percentOff = percentOffOf(action);
  return {
    id: promo.id,
    version: promo.version,
    name: promo.name,
    description: promo.description,
    kind: offerKindOf({ activation: promo.activation, action, hasMinSpend: minSpend !== undefined }),
    actionType: action.type,
    summary: promo.summary,
    headline: offerHeadline(action),
    terms: offerTerms(promo.conditions),
    ...(promo.endsAt && { endsAt: promo.endsAt.toISOString() }),
    ...(promo.code && { code: promo.code }),
    pieces,
    ...(found && { example: found }),
    ...(action.type === 'tiered' && { tiers: action.tiers.map(t => ({ ...t, reward: describeTierReward(t) })) }),
    ...(percentOff !== undefined && { percentOff }),
  };
}

function matching(selector: ProductSelector | undefined, limit: number, query?: PieceQuery): Promise<CatalogProduct[]> {
  return catalog.findMatching(selector ? [selector] : [], limit, query);
}

/** The pieces an offer applies to, and the bags its worked example may be priced on. */
async function candidates(action: ActionSpec, now: Date, minSpend?: number): Promise<{ pieces: OfferProduct[]; carts: ExampleCart[] }> {
  const pieces = (products: readonly CatalogProduct[], minStock = 1) =>
    unique(products)
      .flatMap(p => inStockPiece(p, minStock) ?? [])
      .slice(0, MAX_PIECES);
  switch (action.type) {
    case 'fixedBundle': {
      const slots = await Promise.all(
        action.components.map(async c => ({ qty: c.qty, products: await matching(c.selector, SLOT_CANDIDATES) })),
      );
      return { pieces: pieces(slots.flatMap(s => s.products)), carts: bundleCarts(slots, action.price) };
    }
    case 'mixAndMatch': {
      const products = await matching(action.selector, MAX_PIECES);
      return { pieces: pieces(products), carts: multiUnitCarts(products.slice(0, POOL), action.quantity, action.price) };
    }
    case 'buyXGetY': {
      const products = await matching(action.selector, MAX_PIECES);
      return { pieces: pieces(products), carts: multiUnitCarts(products.slice(0, POOL), action.buyQty + action.getQty) };
    }
    case 'markdown': {
      const products = await matching(action.selector, MAX_PIECES);
      return { pieces: pieces(products), carts: singleCarts(products) };
    }
    case 'clearance': {
      const products = await matching(action.selector, MAX_PIECES, clearanceEligibility(action, now));
      return { pieces: pieces(products, action.minStock), carts: singleCarts(products, { minStock: action.minStock }) };
    }
    case 'percentOff':
    case 'flatOff': {
      const products = await matching(action.selector, MAX_PIECES);
      return { pieces: action.selector ? pieces(products) : [], carts: singleCarts(products, { minSpend }) };
    }
    case 'tiered':
    case 'freeShipping':
      // Thresholds and delivery terms are stated in words; there is no single bag that shows them best.
      return { pieces: [], carts: [] };
  }
}

/**
 * Prices candidate bags through the pricing service, exactly as the bag would (all live offers,
 * the optimizer choosing), and keeps the first one in which this offer is actually applied.
 */
async function example(promo: LivePromotion, carts: readonly ExampleCart[]): Promise<OfferExample | undefined> {
  const segment = segmentOf(promo.conditions);
  const paymentMethod = paymentMethodOf(promo.conditions);
  log.debug({ promotionId: promo.id, candidateBags: carts.length }, 'Example: pricing candidate bags until one gets this offer');
  for (const cart of carts) {
    const breakdown = await pricing.price(
      { items: toItems(cart), codes: promo.code ? [promo.code] : [], ...(paymentMethod && { paymentMethod }) },
      {},
      { segment: segment ?? 'guest' },
    );
    const applied = breakdown.applied.find(a => a.promotionId === promo.id);
    if (!applied || applied.amount <= 0) continue;
    return toExample(cart, breakdown, promo.id, segment);
  }
  return undefined;
}

function toExample(cart: ExampleCart, b: PriceBreakdown, promotionId: string, segment?: CustomerSegment): OfferExample {
  const shipping = shippingCharged(b);
  const total = b.total - shipping;
  const offerSaving = b.applied.filter(a => a.promotionId === promotionId).reduce((s, a) => s + a.amount, 0);
  return {
    lines: cart.map(l => ({ ...toPiece(l.product, l), qty: l.qty })),
    listTotal: b.listSubtotal,
    total,
    saving: b.listSubtotal - total,
    offerSaving,
    shipping,
    alsoApplied: b.applied.filter(a => a.promotionId !== promotionId && a.stage !== 'shipping').map(a => a.name),
    // Examples are priced for a guest unless the offer names another kind of customer.
    ...(segment && segment !== 'guest' && { pricedFor: segment }),
  };
}
