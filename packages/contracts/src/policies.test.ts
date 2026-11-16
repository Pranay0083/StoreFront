import { describe, expect, it } from 'vitest';
import { MAX_CART_LINES, MAX_LINE_QTY } from './cart';
import { FREE_SHIPPING_THRESHOLD, SHIPPING_FEE, formatINR } from './money';
import { MAX_PROMO_CODES } from './pricing';
import {
  CUSTOMER_CANCELLABLE_STATUSES,
  CreateOrderSchema,
  ORDER_STATUSES,
  PARTIAL_REFUND_STATUSES,
  REFUND_WINDOW_DAYS,
  canTransition,
} from './orders';
import {
  POLICIES,
  POLICY_HIGHLIGHTS,
  POLICY_SLUGS,
  getPolicy,
  policyDigest,
  policyPath,
  policySectionText,
  type PolicyBlock,
  type PolicySlug,
} from './policies';

/** A whole policy as plain text, section by section. */
function policyText(slug: PolicySlug): string {
  const doc = getPolicy(slug)!;
  const blockText = (b: PolicyBlock) =>
    b.type === 'paragraph'
      ? b.text
      : b.type === 'list'
        ? b.items.map(i => `- ${i}`).join('\n')
        : [b.caption, b.columns.join(' | '), ...b.rows.map(r => r.join(' | '))].join('\n');
  return [doc.title, doc.summary, ...doc.sections.map(s => [s.heading, ...s.blocks.map(blockText)].join('\n'))].join('\n\n');
}

const text = (slug: PolicySlug) => policyText(slug) + '\n' + policyDigest(slug);

describe('policy documents', () => {
  it('has exactly one document per slug, each with content and unique section anchors', () => {
    expect(POLICIES.map(d => d.slug).sort()).toEqual([...POLICY_SLUGS].sort());
    for (const doc of POLICIES) {
      expect(doc.summary.length).toBeLessThanOrEqual(120);
      expect(doc.lastUpdated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(doc.keyPoints.length).toBeGreaterThan(0);
      const ids = doc.sections.map(s => s.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const s of doc.sections) expect(s.blocks.length).toBeGreaterThan(0);
    }
    expect(getPolicy('nope')).toBeUndefined();
  });

  it('reads one section as plain sentences', () => {
    expect(policySectionText('help', 'contact')).toMatch(/^STOREFRONT is a demo store/);
    expect(() => policySectionText('help', 'nope')).toThrow('Policy help has no section nope');
  });

  it('points every highlight at a section that exists', () => {
    for (const h of Object.values(POLICY_HIGHLIGHTS)) {
      const doc = getPolicy(h.slug)!;
      if ('section' in h) expect(doc.sections.map(s => s.id)).toContain(h.section);
    }
    expect(policyPath('returns')).toBe('/policies/returns');
    expect(policyPath('payments', 'stock-hold')).toBe('/policies/payments#stock-hold');
  });

  it('never invents contact details or legal entities', () => {
    const all = POLICY_SLUGS.map(policyText).join('\n');
    expect(all).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
    expect(all).not.toMatch(/\+91|\b\d{10}\b|GSTIN|CIN\b|Pvt\.? Ltd|Private Limited|LLP\b/);
  });
});

describe('policies state the rules the code enforces', () => {
  it('delivery: states the free-shipping threshold and flat fee checkout charges', () => {
    for (const t of [text('shipping'), POLICY_HIGHLIGHTS.delivery.text]) {
      expect(t).toContain(formatINR(FREE_SHIPPING_THRESHOLD));
      expect(t).toContain(formatINR(SHIPPING_FEE));
    }
  });

  it('returns: the refund window, partial returns after delivery and refunded delivery', () => {
    expect(PARTIAL_REFUND_STATUSES).toContain('delivered');
    expect(text('returns')).toContain(`${REFUND_WINDOW_DAYS} days of delivery`);
    expect(POLICY_HIGHLIGHTS.returns.text).toContain(`${REFUND_WINDOW_DAYS} days`);
    expect(text('returns')).toMatch(/Delivery is refunded .*nothing on the order unrefunded/);
  });

  it('cancellations: possible before shipping and never after', () => {
    expect(CUSTOMER_CANCELLABLE_STATUSES).not.toContain('shipped');
    expect(CUSTOMER_CANCELLABLE_STATUSES).not.toContain('delivered');
    expect(canTransition('shipped', 'cancelled')).toBe(false);
    expect(canTransition('shipped', 'refund_requested')).toBe(false);
    for (const s of CUSTOMER_CANCELLABLE_STATUSES) expect(ORDER_STATUSES.indexOf(s)).toBeLessThan(ORDER_STATUSES.indexOf('shipped'));
    expect(text('cancellations')).toContain('waiting for payment, paid or packed');
  });

  it('terms: order limits are read from the checkout schema', () => {
    const id = (i: number) => i.toString(16).padStart(24, '0');
    const line = (qty: number) => [{ productId: id(0), size: 'M', qty }];
    const tooMany = (n: number) => Array.from({ length: n }, (_, i) => ({ productId: id(i), size: 'M', qty: 1 }));
    const address = { name: 'Asha', line1: '12 Lake Road', city: 'Pune', state: 'MH', pincode: '411001', phone: '9876543210' };
    expect(CreateOrderSchema.safeParse({ items: tooMany(MAX_CART_LINES), address }).success).toBe(true);
    expect(CreateOrderSchema.safeParse({ items: tooMany(MAX_CART_LINES + 1), address }).success).toBe(false);
    const codes = (n: number) => Array.from({ length: n }, (_, i) => `CODE${i}`);
    expect(CreateOrderSchema.safeParse({ items: tooMany(1), address, codes: codes(MAX_PROMO_CODES) }).success).toBe(true);
    expect(CreateOrderSchema.safeParse({ items: tooMany(1), address, codes: codes(MAX_PROMO_CODES + 1) }).success).toBe(false);
    expect(CreateOrderSchema.safeParse({ items: line(MAX_LINE_QTY), address }).success).toBe(true);
    expect(CreateOrderSchema.safeParse({ items: line(MAX_LINE_QTY + 1), address }).success).toBe(false);
    expect(text('terms')).toContain(`Up to ${MAX_PROMO_CODES} promo codes`);
  });

  it('privacy: names what is stored and that payment details stay with Razorpay', () => {
    const privacy = text('privacy');
    for (const subject of ['password', 'delivery address', 'cookie', 'visitor ID', 'transcript', 'Razorpay', 'AI provider']) {
      expect(privacy).toContain(subject);
    }
  });
});
