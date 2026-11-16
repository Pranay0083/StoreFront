import type { Order } from '@storefront/contracts';
import type { ReceiptData } from '@/components/price-breakdown';

/**
 * A placed order's receipt, from what the order stored when it was priced, so it prints on the same
 * paper as the bag did. Orders placed before the optimizer carry only a discount total, set as one line.
 */
export function orderReceipt(order: Order): ReceiptData {
  const lines = order.items.map(i => ({ productId: i.productId, size: i.size, title: i.title, qty: i.qty, unitPrice: i.price }));
  const p = order.pricing;
  if (p) return { ...p.stages, lines, applied: p.applied, explanations: p.explanations ?? [], optimizer: p.optimizer };

  return {
    lines,
    listSubtotal: order.subtotal,
    markdownTotal: 0,
    bundleDiscount: 0,
    cartDiscount: order.discount,
    codeDiscount: 0,
    shipping: order.shipping,
    shippingDiscount: 0,
    total: order.total,
    totalSavings: order.discount,
    applied: [],
    explanations: order.couponCode ? [`Coupon ${order.couponCode} was applied when this order was placed.`] : [],
  };
}
