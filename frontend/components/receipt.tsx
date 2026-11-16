import type { AppliedPromotion, OrderPricingStages, PricingStageName } from '@storefront/contracts';
import { cn } from '@/lib/utils';

/*
 * The shop's paper. Every receipt (the bag, checkout, a placed order, the home page's look, an
 * advertised offer and the back office's simulator) sets its figures as these till lines, and reads
 * them from what the engine returned: nothing here adds up money of its own.
 */

/** What a receipt prints from: the engine's stage totals and the offers it applied. A live quote and a placed order both have it. */
export type ReceiptFigures = OrderPricingStages & { applied: AppliedPromotion[] };

type DiscountStage = Exclude<PricingStageName, 'shipping'>;

/** Discount stages in the order the engine applies them, as the customer reads them. */
const DISCOUNT_STAGES: Array<{ stage: DiscountStage; label: string; amount: (f: ReceiptFigures) => number }> = [
  { stage: 'markdown', label: 'Sale prices', amount: f => f.markdownTotal },
  { stage: 'bundle', label: 'Bundle offers', amount: f => f.bundleDiscount },
  { stage: 'cart', label: 'Order offers', amount: f => f.cartDiscount },
  { stage: 'code', label: 'Promo codes', amount: f => f.codeDiscount },
];

export interface DiscountGroup {
  stage: DiscountStage;
  label: string;
  total: number;
  promos: AppliedPromotion[];
}

/** The stages that took money off, each with the offers that make it up. */
export const discountGroups = (f: ReceiptFigures): DiscountGroup[] =>
  DISCOUNT_STAGES.map(s => ({
    stage: s.stage,
    label: s.label,
    total: s.amount(f),
    promos: f.applied.filter(a => a.stage === s.stage),
  })).filter(g => g.total > 0);

/** Shipping as charged: the fee less any free-delivery offer. */
export const shippingCharged = (f: Pick<OrderPricingStages, 'shipping' | 'shippingDiscount'>) => f.shipping - f.shippingDiscount;

/** One till line: the label (and a note under it) on the left, the figure on the one right edge. */
export function ReceiptLine({
  label,
  note,
  value,
  testId,
  className,
}: {
  label: React.ReactNode;
  note?: React.ReactNode;
  value: React.ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <div className={cn('flex items-baseline justify-between gap-6', className)}>
      <span className="min-w-0">
        {label}
        {note && <span className="block text-sm text-muted-foreground">{note}</span>}
      </span>
      <span className="shrink-0" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}
