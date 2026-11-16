export interface ApiErrorDetail {
  path: string;
  message: string;
}

export interface ApiErrorBody {
  error: string;
  code?: string;
  details?: ApiErrorDetail[];
}

/** Error codes clients branch on. */
export const ERROR_CODES = {
  CSRF_INVALID: 'CSRF_INVALID',
  QUOTE_EXPIRED: 'QUOTE_EXPIRED',
  PRICE_CHANGED: 'PRICE_CHANGED',
  QUOTE_CART_MISMATCH: 'QUOTE_CART_MISMATCH',
  PROMOTION_EXHAUSTED: 'PROMOTION_EXHAUSTED',
} as const;
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Checkout failures that mean the quote is stale: fetch a new one and let the customer review it. */
export const REQUOTE_ERROR_CODES: readonly ErrorCode[] = [
  ERROR_CODES.PRICE_CHANGED,
  ERROR_CODES.QUOTE_EXPIRED,
  ERROR_CODES.QUOTE_CART_MISMATCH,
  ERROR_CODES.PROMOTION_EXHAUSTED,
];
