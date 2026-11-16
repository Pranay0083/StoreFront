'use client';

import { Plus, Trash2 } from 'lucide-react';
import { FieldLabel } from '@/components/admin/ledger';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  CUSTOMER_SEGMENTS,
  HOURS_PER_DAY,
  MAX_CONDITION_QTY,
  paiseToRupees,
  PAYMENT_METHODS,
  rupeesToPaise,
  type ActionSpec,
  type ActionType,
  type ConditionSpec,
  type CustomerSegment,
  type PaymentMethod,
  type ProductSelector,
  type PromotionActivation,
} from '@storefront/contracts';

const list = (v: string) =>
  v
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

/**
 * Whether the storefront advertises the offer while it is live (home page, /offers, product cards).
 * Automatic offers default to shown; a code defaults to private, so it is only published on purpose.
 */
export function StorefrontToggle({
  checked,
  activation,
  onChange,
}: {
  checked: boolean;
  activation: PromotionActivation;
  onChange: (show: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2.5 text-sm">
      <input
        type="checkbox"
        data-testid="promotion-show-on-storefront"
        className="mt-0.5 h-4 w-4 accent-foreground"
        checked={checked}
        onChange={e => onChange(e.target.checked)}
      />
      <span>
        Show on the storefront
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {activation === 'code'
            ? 'Off by default for codes. When on, the code itself is printed on the home page and /offers while the offer is live.'
            : 'Advertised on the home page, /offers and the cards of its pieces while it is live.'}
        </span>
      </span>
    </label>
  );
}

function RupeeInput({ value, onChange }: { value: number | undefined; onChange: (paise: number | undefined) => void }) {
  return (
    <Input
      type="number"
      min={0}
      step="0.01"
      value={value === undefined ? '' : paiseToRupees(value)}
      onChange={e => onChange(e.target.value === '' ? undefined : rupeesToPaise(Number(e.target.value)))}
      className="h-9"
    />
  );
}

function NumberInput({ value, onChange, min = 0, max }: { value: number; onChange: (n: number) => void; min?: number; max?: number }) {
  return <Input type="number" min={min} max={max} value={value} onChange={e => onChange(Number(e.target.value))} className="h-9" />;
}

function SelectorEditor({ value, onChange }: { value: ProductSelector | undefined; onChange: (s: ProductSelector) => void }) {
  const set = (key: keyof ProductSelector, raw: string) => {
    const next: Record<string, string[]> = { ...(value ?? {}) };
    const items = list(raw);
    if (items.length) next[key] = items;
    else delete next[key];
    onChange(next as ProductSelector);
  };
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <FieldLabel label="Categories (comma-separated)">
        <Input defaultValue={value?.categories?.join(', ')} onBlur={e => set('categories', e.target.value)} className="h-9" />
      </FieldLabel>
      <FieldLabel label="Product slugs">
        <Input defaultValue={value?.slugs?.join(', ')} onBlur={e => set('slugs', e.target.value)} className="h-9" />
      </FieldLabel>
      <FieldLabel label="Product ids">
        <Input defaultValue={value?.productIds?.join(', ')} onBlur={e => set('productIds', e.target.value)} className="h-9" />
      </FieldLabel>
    </div>
  );
}

const CONDITION_LABELS: Record<ConditionSpec['type'], string> = {
  all: 'All of these',
  any: 'Any of these',
  not: 'Not this',
  cartContains: 'Cart contains',
  minSubtotal: 'Minimum subtotal',
  customerSegment: 'Customer segment',
  dateWindow: 'Days and hours',
  paymentMethod: 'Payment method',
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function defaultCondition(type: ConditionSpec['type']): ConditionSpec {
  switch (type) {
    case 'all':
    case 'any':
      return { type, conditions: [{ type: 'minSubtotal', amount: 100_000 }] };
    case 'not':
      return { type, condition: { type: 'customerSegment', segment: 'guest' } };
    case 'cartContains':
      return { type, selector: { categories: ['Men'] }, minQty: 1 };
    case 'minSubtotal':
      return { type, amount: 100_000 };
    case 'customerSegment':
      return { type, segment: 'firstOrder' };
    case 'dateWindow':
      return { type, daysOfWeek: [5, 6] };
    case 'paymentMethod':
      return { type, methods: ['upi'] };
  }
}

/** Recursive editor for the Specification/Composite condition tree. */
export function ConditionEditor({
  value,
  onChange,
  onRemove,
  depth = 0,
}: {
  value: ConditionSpec;
  onChange: (c: ConditionSpec) => void;
  onRemove?: () => void;
  depth?: number;
}) {
  return (
    <div className={`space-y-3 border-l-2 pl-4 ${depth % 2 ? 'border-border' : 'border-foreground/25'}`} data-testid="condition-node">
      <div className="flex items-center gap-2">
        <select
          value={value.type}
          onChange={e => onChange(defaultCondition(e.target.value as ConditionSpec['type']))}
          className="h-9 border border-input bg-card px-2.5 text-sm transition-[border-color] duration-150 focus-visible:border-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
          aria-label="Condition type"
        >
          {Object.entries(CONDITION_LABELS).map(([k, label]) => (
            <option key={k} value={k} disabled={depth >= 3 && (k === 'all' || k === 'any' || k === 'not')}>
              {label}
            </option>
          ))}
        </select>
        {onRemove && (
          <Button type="button" size="sm" variant="ghost" onClick={onRemove} aria-label="Remove condition">
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>

      <div key={value.type} className="space-y-2">
        {(value.type === 'all' || value.type === 'any') && (
          <div className="space-y-2">
            {value.conditions.map((c, i) => (
              <ConditionEditor
                key={i}
                depth={depth + 1}
                value={c}
                onChange={next => onChange({ ...value, conditions: value.conditions.map((x, j) => (j === i ? next : x)) })}
                onRemove={
                  value.conditions.length > 1
                    ? () => onChange({ ...value, conditions: value.conditions.filter((_, j) => j !== i) })
                    : undefined
                }
              />
            ))}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onChange({ ...value, conditions: [...value.conditions, defaultCondition('minSubtotal')] })}
            >
              <Plus className="mr-1 h-4 w-4" /> Add condition
            </Button>
          </div>
        )}
        {value.type === 'not' && (
          <ConditionEditor depth={depth + 1} value={value.condition} onChange={c => onChange({ ...value, condition: c })} />
        )}
        {value.type === 'cartContains' && (
          <div className="space-y-2">
            <SelectorEditor value={value.selector} onChange={selector => onChange({ ...value, selector })} />
            <FieldLabel label="At least this many units" className="w-48">
              <NumberInput value={value.minQty} min={1} max={MAX_CONDITION_QTY} onChange={minQty => onChange({ ...value, minQty })} />
            </FieldLabel>
          </div>
        )}
        {value.type === 'minSubtotal' && (
          <FieldLabel label="Subtotal of at least (₹)" className="w-48">
            <RupeeInput value={value.amount} onChange={amount => onChange({ ...value, amount: amount ?? 0 })} />
          </FieldLabel>
        )}
        {value.type === 'customerSegment' && (
          <select
            value={value.segment}
            onChange={e => onChange({ ...value, segment: e.target.value as CustomerSegment })}
            className="h-9 border border-input bg-card px-2.5 text-sm transition-[border-color] duration-150 focus-visible:border-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
            aria-label="Segment"
          >
            {CUSTOMER_SEGMENTS.map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        )}
        {value.type === 'dateWindow' && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
              {DAYS.map((d, i) => (
                <label key={d} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-foreground"
                    checked={value.daysOfWeek?.includes(i) ?? false}
                    onChange={e => {
                      const days = new Set(value.daysOfWeek ?? []);
                      if (e.target.checked) days.add(i);
                      else days.delete(i);
                      onChange({ ...value, daysOfWeek: days.size ? [...days].sort() : undefined });
                    }}
                  />
                  {d}
                </label>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <FieldLabel label="From hour">
                <NumberInput
                  value={value.hours?.start ?? 0}
                  max={HOURS_PER_DAY - 1}
                  onChange={start => onChange({ ...value, hours: { start, end: value.hours?.end ?? HOURS_PER_DAY } })}
                />
              </FieldLabel>
              <FieldLabel label="To hour">
                <NumberInput
                  value={value.hours?.end ?? HOURS_PER_DAY}
                  min={1}
                  max={HOURS_PER_DAY}
                  onChange={end => onChange({ ...value, hours: { start: value.hours?.start ?? 0, end } })}
                />
              </FieldLabel>
            </div>
          </div>
        )}
        {value.type === 'paymentMethod' && (
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            {PAYMENT_METHODS.map(m => (
              <label key={m} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-foreground"
                  checked={value.methods.includes(m)}
                  onChange={e =>
                    onChange({
                      ...value,
                      methods: e.target.checked ? [...value.methods, m] : value.methods.filter((x: PaymentMethod) => x !== m),
                    })
                  }
                />
                {m}
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export const ACTION_LABELS: Record<ActionType, string> = {
  fixedBundle: 'Fixed-price bundle',
  mixAndMatch: 'Mix and match (any N for ₹X)',
  buyXGetY: 'Buy X get Y',
  tiered: 'Tiered spend discount',
  percentOff: 'Percent off',
  flatOff: 'Flat amount off',
  freeShipping: 'Free shipping',
  markdown: 'Markdown (sale price)',
  clearance: 'Clearance (stock/age based)',
};

export function defaultAction(type: ActionType): ActionSpec {
  switch (type) {
    case 'fixedBundle':
      return { type, components: [{ selector: { slugs: [] }, qty: 1 }], price: 199_900 };
    case 'mixAndMatch':
      return { type, selector: { categories: ['Men'] }, quantity: 3, price: 149_900 };
    case 'buyXGetY':
      return { type, selector: { categories: ['Accessories'] }, buyQty: 2, getQty: 1, percentOff: 100 };
    case 'tiered':
      return { type, tiers: [{ minSubtotal: 300_000, percentOff: 10 }] };
    case 'percentOff':
      return { type, percent: 10 };
    case 'flatOff':
      return { type, amount: 50_000 };
    case 'freeShipping':
      return { type };
    case 'markdown':
      return { type, selector: { categories: ['Women'] }, percentOff: 20 };
    case 'clearance':
      return { type, percentOff: 20, minStock: 15, minAgeDays: 60 };
  }
}

/** The fields each discount action takes. */
export function ActionEditor({ value, onChange }: { value: ActionSpec; onChange: (a: ActionSpec) => void }) {
  return (
    <div className="space-y-3" data-testid="action-editor">
      <select
        value={value.type}
        onChange={e => onChange(defaultAction(e.target.value as ActionType))}
        className="h-9 border border-input bg-card px-2.5 text-sm transition-[border-color] duration-150 focus-visible:border-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
        aria-label="Action type"
      >
        {Object.entries(ACTION_LABELS).map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>

      <div key={value.type}>
        {value.type === 'fixedBundle' && (
          <div className="space-y-3">
            {value.components.map((c, i) => (
              <div key={i} className="border border-border p-3">
                <div className="flex items-center justify-between text-[13px] font-medium">
                  Component {i + 1}
                  {value.components.length > 1 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => onChange({ ...value, components: value.components.filter((_, j) => j !== i) })}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                <SelectorEditor
                  value={c.selector}
                  onChange={selector =>
                    onChange({ ...value, components: value.components.map((x, j) => (j === i ? { ...x, selector } : x)) })
                  }
                />
                <FieldLabel label="Quantity" className="mt-2 w-32">
                  <NumberInput
                    value={c.qty}
                    min={1}
                    max={4}
                    onChange={qty => onChange({ ...value, components: value.components.map((x, j) => (j === i ? { ...x, qty } : x)) })}
                  />
                </FieldLabel>
              </div>
            ))}
            <div className="flex items-end gap-3">
              {value.components.length < 4 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => onChange({ ...value, components: [...value.components, { selector: { categories: ['Men'] }, qty: 1 }] })}
                >
                  <Plus className="mr-1 h-4 w-4" /> Component
                </Button>
              )}
              <FieldLabel label="Bundle price (₹)" className="w-48">
                <RupeeInput value={value.price} onChange={price => onChange({ ...value, price: price ?? 0 })} />
              </FieldLabel>
            </div>
          </div>
        )}
        {value.type === 'mixAndMatch' && (
          <div className="space-y-2">
            <SelectorEditor value={value.selector} onChange={selector => onChange({ ...value, selector })} />
            <div className="grid gap-3 sm:grid-cols-3">
              <FieldLabel label="Any N items">
                <NumberInput value={value.quantity} min={2} max={6} onChange={quantity => onChange({ ...value, quantity })} />
              </FieldLabel>
              <FieldLabel label="For (₹)">
                <RupeeInput value={value.price} onChange={price => onChange({ ...value, price: price ?? 0 })} />
              </FieldLabel>
            </div>
          </div>
        )}
        {value.type === 'buyXGetY' && (
          <div className="space-y-2">
            <SelectorEditor value={value.selector} onChange={selector => onChange({ ...value, selector })} />
            <div className="grid gap-3 sm:grid-cols-3">
              <FieldLabel label="Buy">
                <NumberInput value={value.buyQty} min={1} max={4} onChange={buyQty => onChange({ ...value, buyQty })} />
              </FieldLabel>
              <FieldLabel label="Get (cheapest)">
                <NumberInput value={value.getQty} min={1} max={2} onChange={getQty => onChange({ ...value, getQty })} />
              </FieldLabel>
              <FieldLabel label="% off those">
                <NumberInput value={value.percentOff} min={1} max={100} onChange={percentOff => onChange({ ...value, percentOff })} />
              </FieldLabel>
            </div>
          </div>
        )}
        {value.type === 'tiered' && (
          <div className="space-y-2">
            {value.tiers.map((t, i) => (
              <div key={i} className="flex items-end gap-2">
                <FieldLabel label="Spend at least (₹)">
                  <RupeeInput
                    value={t.minSubtotal}
                    onChange={minSubtotal =>
                      onChange({ ...value, tiers: value.tiers.map((x, j) => (j === i ? { ...x, minSubtotal: minSubtotal ?? 0 } : x)) })
                    }
                  />
                </FieldLabel>
                <FieldLabel label="% off">
                  <NumberInput
                    value={t.percentOff ?? 0}
                    min={1}
                    max={100}
                    onChange={percentOff =>
                      onChange({ ...value, tiers: value.tiers.map((x, j) => (j === i ? { minSubtotal: x.minSubtotal, percentOff } : x)) })
                    }
                  />
                </FieldLabel>
                {value.tiers.length > 1 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => onChange({ ...value, tiers: value.tiers.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
            {value.tiers.length < 5 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  onChange({
                    ...value,
                    tiers: [
                      ...value.tiers,
                      {
                        minSubtotal: (value.tiers.at(-1)?.minSubtotal ?? 0) + 200_000,
                        percentOff: (value.tiers.at(-1)?.percentOff ?? 5) + 5,
                      },
                    ],
                  })
                }
              >
                <Plus className="mr-1 h-4 w-4" /> Tier
              </Button>
            )}
          </div>
        )}
        {value.type === 'percentOff' && (
          <div className="grid gap-3 sm:grid-cols-3">
            <FieldLabel label="Percent off">
              <NumberInput value={value.percent} min={1} max={100} onChange={percent => onChange({ ...value, percent })} />
            </FieldLabel>
            <FieldLabel label="Capped at (₹, optional)">
              <RupeeInput value={value.maxDiscount} onChange={maxDiscount => onChange({ ...value, maxDiscount })} />
            </FieldLabel>
          </div>
        )}
        {value.type === 'flatOff' && (
          <FieldLabel label="Amount off (₹)" className="w-48">
            <RupeeInput value={value.amount} onChange={amount => onChange({ ...value, amount: amount ?? 0 })} />
          </FieldLabel>
        )}
        {(value.type === 'markdown' || value.type === 'clearance') && (
          <div className="space-y-2">
            <SelectorEditor value={value.selector} onChange={selector => onChange({ ...value, selector })} />
            <div className="grid gap-3 sm:grid-cols-3">
              <FieldLabel label="Percent off">
                <NumberInput value={value.percentOff} min={1} max={100} onChange={percentOff => onChange({ ...value, percentOff })} />
              </FieldLabel>
              {value.type === 'clearance' && (
                <>
                  <FieldLabel label="Only sizes with stock ≥">
                    <NumberInput value={value.minStock} min={1} onChange={minStock => onChange({ ...value, minStock })} />
                  </FieldLabel>
                  <FieldLabel label="Listed for at least (days)">
                    <NumberInput value={value.minAgeDays} onChange={minAgeDays => onChange({ ...value, minAgeDays })} />
                  </FieldLabel>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
