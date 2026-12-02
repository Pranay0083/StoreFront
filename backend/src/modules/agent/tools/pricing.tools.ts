import { formatINR, MAX_CART_LINES, MAX_LINE_QTY, MAX_PROMO_CODES, shippingCharged, type PriceBreakdown } from '@storefront/contracts';
import { z } from 'zod';
import type * as catalogService from '../../catalog/catalog.service';
import type * as offersModule from '../../offers/offers.service';
import type * as pricingModule from '../../pricing/pricing.service';
import { AgentTool, type ToolContext, type ToolResult } from './agent-tool';

// Transitional: the assistant's tools are still classes and receive offers (now a function module).
type OffersService = typeof offersModule;

// Transitional: the assistant's tools are still classes and receive pricing (now a function module).
type PricingService = typeof pricingModule;

// Transitional: the assistant still receives the catalog (now a function module) as a dependency.
type CatalogService = typeof catalogService;

function breakdownSummary(b: PriceBreakdown) {
  return {
    items: b.lines.map(l => ({ title: l.title, slug: l.slug, size: l.size, qty: l.qty, lineTotal: formatINR(l.lineTotal) })),
    listSubtotal: formatINR(b.listSubtotal),
    totalSavings: formatINR(b.totalSavings),
    shipping: shippingCharged(b) > 0 ? formatINR(shippingCharged(b)) : 'Free',
    total: formatINR(b.total),
    appliedOffers: b.applied.map(a => ({ name: a.name, saving: formatINR(a.amount), code: a.code ?? null })),
    explanations: b.explanations,
    suggestions: b.suggestions.map(s => ({ message: s.message, slug: s.slug ?? null, extraSavings: formatINR(s.extraSavings) })),
    rejectedCodes: b.rejectedCodes,
  };
}

const QuoteSchema = z.object({
  items: z
    .array(z.object({ slug: z.string().min(1).max(120), size: z.string().min(1).max(20), qty: z.number().int().min(1).max(MAX_LINE_QTY) }))
    .max(MAX_CART_LINES)
    .optional()
    .describe("Items to price; omit to price the customer's current bag"),
  codes: z.array(z.string().max(30)).max(MAX_PROMO_CODES).optional().describe('Promo codes the customer mentioned'),
});

export class GetBestPriceTool extends AgentTool<typeof QuoteSchema> {
  readonly name = 'get_best_price';
  readonly title = 'Get best price';
  readonly description =
    'Price a bag with the promotion engine, which automatically finds the cheapest combination of offers. Returns totals, applied offers and suggestions that unlock more savings.';
  readonly schema = QuoteSchema;

  constructor(
    private readonly pricing: PricingService,
    private readonly catalog: CatalogService,
  ) {
    super();
  }

  async execute(args: z.infer<typeof QuoteSchema>, ctx: ToolContext): Promise<ToolResult> {
    let items = ctx.cart.map(l => ({ productId: String(l.productId), size: l.size, qty: l.qty }));
    if (args.items?.length) {
      items = [];
      for (const it of args.items) {
        const product = await this.catalog.findBySlug(it.slug);
        if (!product) return { error: `No product found with slug "${it.slug}"` };
        items.push({ productId: String(product._id), size: it.size, qty: it.qty });
      }
    }
    if (!items.length) return { error: 'The bag is empty. Ask which products the customer wants priced.' };
    const quote = await this.pricing.quote({ items, codes: args.codes }, { userId: ctx.user?.id });
    return breakdownSummary(quote.breakdown);
  }
}

const BundlesSchema = z.object({ slug: z.string().min(1).max(120).describe('Product slug') });

export class SuggestBundlesTool extends AgentTool<typeof BundlesSchema> {
  readonly name = 'suggest_bundles';
  readonly title = 'Suggest bundles';
  readonly description = 'Offers that include a product: combos, buy-X-get-Y and mix-and-match deals, with bundle prices and savings.';
  readonly schema = BundlesSchema;

  constructor(
    private readonly offers: Pick<OffersService, 'bundlesForProduct'>,
    private readonly catalog: CatalogService,
  ) {
    super();
  }

  async execute({ slug }: z.infer<typeof BundlesSchema>): Promise<ToolResult> {
    const product = await this.catalog.findBySlug(slug);
    if (!product) return { error: `No product found with slug "${slug}"` };
    const offers = await this.offers.bundlesForProduct(String(product._id));
    return {
      product: { title: product.title, slug: product.slug },
      offers: offers.map(o => ({
        name: o.name,
        summary: o.summary,
        components: o.components?.map(c => ({ title: c.title, slug: c.slug, url: `/products/${c.slug}`, price: formatINR(c.price) })) ?? [],
        bundlePrice: o.bundlePrice !== undefined ? formatINR(o.bundlePrice) : null,
        savings: o.savings !== undefined ? formatINR(o.savings) : null,
      })),
    };
  }
}
