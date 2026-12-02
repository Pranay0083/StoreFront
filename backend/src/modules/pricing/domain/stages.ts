import { shippingFor } from '@storefront/contracts';
import type { BundleApplication } from './bundle-optimizer';
import type { MarkdownResult } from './markdown';
import { PricingState } from './pricing-state';
import type { CompiledPromotion } from './promotion';

/** Each stage prices one concern on the shared state; `runStages` applies them in order. */
export type PricingStage = (state: PricingState) => void;

/** Starts a fresh state from the marked-down lines and passes it through every stage in order. */
export function runStages(markdowns: MarkdownResult, stages: readonly PricingStage[]): PricingState {
  const state = new PricingState(markdowns.lines);
  for (const stage of stages) stage(state);
  return state;
}

/** Records markdowns already folded into each line's effective unit price. */
export const markdownStage =
  (markdowns: MarkdownResult): PricingStage =>
  state => {
    for (const [promo, { amount }] of markdowns.applied) state.record(promo, 'markdown', amount);
  };

export const bundleStage =
  (plan: readonly BundleApplication<CompiledPromotion>[]): PricingStage =>
  state => {
    for (const app of plan) {
      const indexes = app.lineUnits.map(u => u.lineIndex);
      const weights = app.lineUnits.map(u => u.units * state.lines[u.lineIndex].line.effectiveUnitPrice);
      state.discountLines(app.promotion, 'bundle', app.savings, indexes, weights);
    }
  };

/** Order-level percentage, flat and tiered discounts, applied in priority order on what is still payable. */
export const cartDiscountStage =
  (promotions: readonly CompiledPromotion[], stage: 'cart' | 'code'): PricingStage =>
  state => {
    for (const promo of promotions) {
      const action = promo.cartAction();
      if (!action) continue;
      const scope = state.scope(action.selector);
      const amount = action.discount(scope.amount, scope.subtotal);
      if (amount <= 0) continue;
      state.discountLines(
        promo,
        stage,
        amount,
        scope.indexes,
        scope.indexes.map(i => state.lines[i].amount),
      );
    }
  };

/** The free-shipping threshold uses the list subtotal so that a markdown can never make an order cost more. */
export const shippingStage =
  (freeShipping: readonly CompiledPromotion[]): PricingStage =>
  state => {
    state.shipping = shippingFor(state.listSubtotal);
    const promo = freeShipping[0];
    if (promo && state.shipping > 0) {
      state.shippingDiscount = state.shipping;
      state.record(promo, 'shipping', state.shipping);
    }
  };
