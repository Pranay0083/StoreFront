import { describe, expect, it } from 'vitest';
import { isStorefrontTag, STOREFRONT_TAGS } from './storefront';

describe('isStorefrontTag', () => {
  it('accepts every tag the API can name', () => {
    for (const tag of [
      STOREFRONT_TAGS.products,
      STOREFRONT_TAGS.offers,
      STOREFRONT_TAGS.product('oxford-cotton-shirt'),
      STOREFRONT_TAGS.productId('64b7f0f0f0f0f0f0f0f0f0f0'),
    ]) {
      expect(isStorefrontTag(tag)).toBe(true);
    }
  });

  it('rejects anything else', () => {
    for (const tag of ['', 'orders', 'product:', 'product:a b', 'products:x', 'xproducts']) expect(isStorefrontTag(tag)).toBe(false);
  });
});
