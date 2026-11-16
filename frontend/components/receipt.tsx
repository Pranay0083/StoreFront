import type { ReactNode } from 'react';
import { formatINR, shippingCharged, type AppliedPromotion, type OrderPricingStages, type PricingStageName } from '@storefront/contracts';
import { fmtMoney } from '@/lib/format';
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

/** One till line: the label (and a note under it) on the left, the figure on the one right edge. */
export function ReceiptLine({
  label,
  note,
  value,
  testId,
  className,
}: {
  label: ReactNode;
  note?: ReactNode;
  value: ReactNode;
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

/** The simulator prints in columns: tabular figures, a tighter gutter. */
export const TABULAR_ROW = 'gap-4 tabular-nums';

export interface FiguresTestIds {
  subtotal?: string;
  total?: string;
  savings?: string;
  /** The promo-code stage's amount. */
  codeDiscount?: string;
  /** Wraps every discount group. */
  discounts?: string;
  /** Wraps the named offers. */
  offers?: string;
}

/** Bag lines print in one after another, 30ms apart, and only lines whose figure changed print again. */
export const printDelay = (index: number) => ({ animationDelay: `${Math.min(index, 8) * 30}ms` });

/**
 * The figures under a receipt's pieces: the discounts, shipping, the total and the saving.
 * - `bag`: the subtotal, each discount stage with the offers that make it up, printing in line by line;
 *   `compact` is the drawer's (smaller total, no offer descriptions).
 * - `look`: no subtotal (the pieces above add up to it), each offer on its own line, printing in after
 *   the `printedBefore` piece lines.
 * - `simulator`: staff's columns, stage totals only, in two-decimal figures.
 */
export function ReceiptTotals({
  figures,
  variant,
  compact = false,
  printedBefore = 0,
  testIds = {},
}: {
  figures: ReceiptFigures;
  variant: 'bag' | 'look' | 'simulator';
  compact?: boolean;
  printedBefore?: number;
  testIds?: FiguresTestIds;
}) {
  const money = variant === 'simulator' ? fmtMoney : formatINR;
  const shipping = shippingCharged(figures);
  const shippingValue = shipping === 0 ? 'Free' : money(shipping);
  const shippingOffers = figures.applied.filter(a => a.stage === 'shipping');
  const saving = figures.totalSavings > 0 ? money(figures.totalSavings) : null;

  if (variant === 'simulator') {
    return (
      <>
        <div className="mt-4 space-y-1.5 border-t border-dashed border-foreground/25 pt-4">
          <ReceiptLine className={TABULAR_ROW} label="List subtotal" value={money(figures.listSubtotal)} />
          {discountGroups(figures).map(g => (
            <ReceiptLine className={TABULAR_ROW} key={g.stage} label={g.label} value={`−${money(g.total)}`} />
          ))}
          <ReceiptLine className={TABULAR_ROW} label="Shipping" value={shippingValue} />
        </div>
        <div className="mt-4 space-y-2 border-t border-dashed border-foreground/25 pt-4">
          <ReceiptLine className={cn(TABULAR_ROW, 'text-base font-bold')} label="Total" value={money(figures.total)} />
          {saving && (
            <ReceiptLine
              className={TABULAR_ROW}
              label={<span className="highlight font-semibold">You save</span>}
              value={<span className="highlight font-semibold">{saving}</span>}
            />
          )}
        </div>
      </>
    );
  }

  if (variant === 'look') {
    // A free-delivery offer is named on the shipping line instead of among the offers.
    const offers = figures.applied.filter(a => a.stage !== 'shipping');
    return (
      <>
        {offers.length > 0 && (
          <ul className="mt-7 space-y-2.5" aria-label="Offers the optimizer applied">
            {offers.map((a, i) => (
              <li key={a.promotionId} className="animate-print" style={{ animationDelay: `${(printedBefore + i) * 40}ms` }}>
                <ReceiptLine label={<span className="font-semibold">{a.name}</span>} note={a.description} value={`−${money(a.amount)}`} />
              </li>
            ))}
          </ul>
        )}
        <div className="mt-7 space-y-1.5">
          <ReceiptLine label="Shipping" note={shippingOffers.map(a => a.name).join(', ') || undefined} value={shippingValue} />
        </div>
        <div className="mt-6 flex items-end justify-between gap-6">
          <span className="text-lg font-semibold">Total</span>
          <span data-testid={testIds.total} className="text-display-md font-extrabold">
            {money(figures.total)}
          </span>
        </div>
        {saving && (
          <p className="mt-3 text-right text-xl font-bold">
            You save <span className="highlight px-1">{saving}</span>
          </p>
        )}
      </>
    );
  }

  const groups = discountGroups(figures);
  let index = 0;
  return (
    <>
      <div className={compact ? 'space-y-2' : 'space-y-3'}>
        <div>
          <PrintedRow
            key={`subtotal:${figures.listSubtotal}`}
            index={index++}
            label="Subtotal"
            value={money(figures.listSubtotal)}
            testId={testIds.subtotal}
          />
        </div>
        {groups.length > 0 && (
          <div data-testid={testIds.discounts}>
            <div data-testid={testIds.offers} className={compact ? 'space-y-2' : 'space-y-3'}>
              {groups.map(g => (
                <PrintedRow
                  key={`${g.stage}:${g.total}:${g.promos.map(p => p.promotionId).join(',')}`}
                  index={index++}
                  label={g.label}
                  value={`−${money(g.total)}`}
                  testId={g.stage === 'code' ? testIds.codeDiscount : undefined}
                >
                  {g.promos.length > 0 && <OfferLines promos={g.promos} compact={compact} />}
                </PrintedRow>
              ))}
            </div>
          </div>
        )}
        <div>
          <PrintedRow key={`shipping:${shipping}`} index={index++} label="Shipping" value={shippingValue}>
            {shippingOffers.length > 0 && <OfferLines promos={shippingOffers} compact={compact} />}
          </PrintedRow>
        </div>
      </div>

      <div
        key={`total:${figures.total}`}
        className={cn('flex animate-print items-baseline justify-between gap-6', compact ? 'mt-4' : 'mt-7')}
        style={printDelay(index++)}
      >
        <span className="text-lg font-bold">Total</span>
        <span
          data-testid={testIds.total}
          className={cn('font-extrabold leading-none tracking-[-0.04em]', compact ? 'text-[1.75rem]' : 'text-[2.5rem] sm:text-[2.75rem]')}
        >
          {money(figures.total)}
        </span>
      </div>
      {saving && (
        <p
          key={`savings:${figures.totalSavings}`}
          data-testid={testIds.savings}
          className="mt-3 animate-print text-right"
          style={printDelay(index++)}
        >
          <span className="highlight px-1.5 py-0.5 font-semibold text-brass-foreground">You save {saving}</span>
        </p>
      )}
    </>
  );
}

function PrintedRow({
  label,
  value,
  testId,
  index,
  children,
}: {
  label: ReactNode;
  value: ReactNode;
  testId?: string;
  index: number;
  children?: ReactNode;
}) {
  return (
    <div className="animate-print" style={printDelay(index)}>
      <ReceiptLine label={label} value={value} testId={testId} />
      {children}
    </div>
  );
}

function OfferLines({ promos, compact }: { promos: AppliedPromotion[]; compact?: boolean }) {
  return (
    <ul className={cn('pl-4', compact ? 'mt-1 space-y-1' : 'mt-2 space-y-2')}>
      {promos.map(a => (
        <li key={a.promotionId} data-testid={`applied-offer-${a.promotionId}`}>
          <div className="flex items-baseline justify-between gap-6">
            <span className="font-medium">
              {a.name}
              {a.code && a.code !== a.name && <span className="font-normal text-muted-foreground"> with {a.code}</span>}
              {a.times > 1 && <span className="font-normal text-muted-foreground"> × {a.times}</span>}
            </span>
            {promos.length > 1 && <span className="shrink-0 text-muted-foreground">−{formatINR(a.amount)}</span>}
          </div>
          {!compact && a.description && <p className="mt-0.5 text-sm text-muted-foreground">{a.description}</p>}
        </li>
      ))}
    </ul>
  );
}
