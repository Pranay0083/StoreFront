import {
  CHECKOUT_HOLD_MINUTES,
  FREE_SHIPPING_THRESHOLD,
  REFUND_WINDOW_DAYS,
  SHIPPING_FEE,
  formatINR,
} from '@storefront/contracts';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../../core/config/env';
import { STORE_INFO } from './store.tools';

describe('store info for the assistant', () => {
  it('quotes amounts exactly as formatINR prints them, so price graders can match them', () => {
    expect(STORE_INFO.shipping).toContain(formatINR(FREE_SHIPPING_THRESHOLD));
    expect(STORE_INFO.shipping).toContain(formatINR(SHIPPING_FEE));
    expect(STORE_INFO.returns).toContain(`${REFUND_WINDOW_DAYS} days`);
    expect(STORE_INFO.cancellations).toMatch(/before it ships/);
  });

  it('states the checkout hold the API actually uses by default', () => {
    const env = loadEnv({ MONGO_URL: 'mongodb://unused', JWT_SECRET: 'test-secret-0123456789' });
    expect(env.RESERVATION_TTL_MINUTES).toBe(CHECKOUT_HOLD_MINUTES);
    expect(STORE_INFO.payments).toContain(`${CHECKOUT_HOLD_MINUTES} minutes`);
  });
});
