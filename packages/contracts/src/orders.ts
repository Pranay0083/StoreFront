import { z } from 'zod';
import { MAX_CART_LINES, MAX_LINE_QTY } from './cart';
import type { Paise } from './money';
import { MAX_PROMO_CODES, PAYMENT_METHODS, type AppliedPromotion, type LineDiscount, type OptimizerReport } from './pricing';

export const ORDER_STATUSES = [
  'created',
  'paid',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
  'refund_requested',
  'partially_refunded',
  'refunded',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Each status as the customer's order pages name it. */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  created: 'Order placed',
  paid: 'Paid',
  packed: 'Packed',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  refund_requested: 'Refund requested',
  partially_refunded: 'Partly refunded',
  refunded: 'Refunded',
};

/** Each status as the admin queues name it: what the team has to do next. */
export const STAFF_ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  created: 'Awaiting payment',
  paid: 'To pack',
  packed: 'To ship',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  refund_requested: 'Refund requested',
  partially_refunded: 'Partly refunded',
  refunded: 'Refunded',
};

/**
 * Full lifecycle. `cancelled` is reserved for orders that were never paid; any paid order leaves
 * through the refund saga (`refund_requested` → `refunded`), whose compensation path returns the
 * order to the status it had before the refund was requested. Delivered orders can also return
 * individual items, which settles as `partially_refunded` until every unit has been refunded.
 */
const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  created: ['paid', 'cancelled'],
  paid: ['packed', 'refund_requested'],
  packed: ['shipped', 'refund_requested'],
  shipped: ['delivered'],
  delivered: ['refund_requested'],
  cancelled: ['refund_requested'],
  refund_requested: ['refunded', 'partially_refunded', 'paid', 'packed', 'delivered', 'cancelled'],
  partially_refunded: ['refund_requested'],
  refunded: [],
};

export const canTransition = (from: OrderStatus, to: OrderStatus): boolean => ORDER_TRANSITIONS[from].includes(to);

/** Transitions an operator may trigger by hand; payment and refund settlement are driven by the gateway. */
export const ADMIN_ORDER_ACTIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  created: ['cancelled'],
  paid: ['packed', 'refund_requested'],
  packed: ['shipped', 'refund_requested'],
  shipped: ['delivered'],
  delivered: ['refund_requested'],
  cancelled: [],
  refund_requested: [],
  partially_refunded: ['refund_requested'],
  refunded: [],
};

/** Statuses from which a customer may cancel; paid orders are cancelled by refunding them. */
export const CUSTOMER_CANCELLABLE_STATUSES: readonly OrderStatus[] = ['created', 'paid', 'packed'];

/** Individual items can only be returned once the goods are with the customer; before that the whole order is cancelled. */
export const PARTIAL_REFUND_STATUSES: readonly OrderStatus[] = ['delivered', 'partially_refunded'];

export const REFUND_WINDOW_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export const isWithinRefundWindow = (deliveredAt: Date, now: Date, windowDays = REFUND_WINDOW_DAYS): boolean =>
  now.getTime() - deliveredAt.getTime() <= windowDays * DAY_MS;

/** What return eligibility reads from an order: `Time` is a Date in the API and an ISO string in the browser. */
interface DeliveryRecord<Time extends Date | string> {
  status: OrderStatus;
  deliveredAt?: Time;
  statusHistory: readonly { to: OrderStatus; at: Time }[];
}

export type ReturnEligibility = 'eligible' | 'not_delivered' | 'window_closed';

/**
 * Whether the customer can return delivered goods at `now`. Orders that have not been delivered are
 * cancelled instead; delivered ones only inside the refund window. Orders delivered before
 * `deliveredAt` was stored carry the date only in their status history; with neither, the window is open.
 */
export function returnEligibility<Time extends Date | string>(
  order: DeliveryRecord<Time>,
  now: Date,
  windowDays = REFUND_WINDOW_DAYS,
): ReturnEligibility {
  if (!PARTIAL_REFUND_STATUSES.includes(order.status)) return 'not_delivered';
  const deliveredAt = order.deliveredAt ?? [...order.statusHistory].reverse().find(e => e.to === 'delivered')?.at;
  return deliveredAt === undefined || isWithinRefundWindow(new Date(deliveredAt), now, windowDays) ? 'eligible' : 'window_closed';
}

export const REVENUE_STATUSES: readonly OrderStatus[] = ['paid', 'packed', 'shipped', 'delivered', 'partially_refunded'];

/** Paid orders the warehouse still has to ship. */
export const AWAITING_FULFILMENT_STATUSES: readonly OrderStatus[] = ['paid', 'packed'];

/** Every status an order can only reach after its payment was captured. */
export const PAID_STATUSES: readonly OrderStatus[] = [...REVENUE_STATUSES, 'refund_requested', 'refunded'];

/** Statuses after which the order goes no further for the customer: it never shipped, or all of it came back. */
export const STOPPED_STATUSES: readonly OrderStatus[] = ['cancelled', 'refunded'];

const RefundLineSchema = z
  .object({
    productId: z.string().min(1, 'Product ID is required'),
    size: z.string().min(1, 'Size is required'),
    qty: z.number().int('Quantity must be a whole number').min(1, 'Quantity must be at least 1').max(MAX_LINE_QTY),
  })
  .strict();

export const RefundRequestSchema = z
  .object({
    reason: z.string().trim().min(3, 'Please tell us why you want a refund').max(500, 'Reason is too long'),
    /** Omit to refund everything not yet refunded. */
    lines: z.array(RefundLineSchema).min(1, 'Choose at least one item').max(MAX_CART_LINES).optional(),
  })
  .strict();
export type RefundRequestInput = z.infer<typeof RefundRequestSchema>;

/**
 * Amount refundable for `units` more units of a line, given how many were already refunded.
 * The line's paid total is split over its units by largest remainder (the first units carry the
 * extra paisa), so refunding every unit, in any number of steps, returns exactly `lineTotal`.
 */
export function refundableAmount(line: { lineTotal: Paise; qty: number }, alreadyRefunded: number, units: number): Paise {
  const base = Math.floor(line.lineTotal / line.qty);
  const extra = line.lineTotal - base * line.qty;
  const from = Math.min(extra, alreadyRefunded);
  const to = Math.min(extra, alreadyRefunded + units);
  return base * units + (to - from);
}

const NAME = 'Enter the name of the person receiving the parcel.';
const LINE1 = 'Enter the house number and street.';
const CITY = 'Enter the city.';
const STATE = 'Enter the state.';
const PINCODE = 'Enter the pincode.';
const PHONE = 'Enter a mobile number for the courier.';

/** Messages are said the way a person would: checkout shows them under each field. */
export const AddressSchema = z
  .object({
    name: z.string({ required_error: NAME }).trim().min(2, NAME),
    line1: z.string({ required_error: LINE1 }).trim().min(4, LINE1),
    city: z.string({ required_error: CITY }).trim().min(2, CITY),
    state: z.string({ required_error: STATE }).trim().min(2, STATE),
    pincode: z
      .string({ required_error: PINCODE })
      .min(1, PINCODE)
      .regex(/^\d{6}$/, 'A pincode has exactly 6 digits.'),
    phone: z
      .string({ required_error: PHONE })
      .min(1, PHONE)
      .regex(/^\d{10}$/, 'A mobile number has exactly 10 digits.'),
  })
  .strict();
export type Address = z.infer<typeof AddressSchema>;

export const CreateOrderSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            productId: z.string({ required_error: 'Product ID is required' }),
            size: z.string({ required_error: 'Size is required' }),
            qty: z
              .number({ required_error: 'Quantity is required' })
              .int('Quantity must be a whole number')
              .min(1, 'Quantity must be at least 1')
              .max(MAX_LINE_QTY, `Quantity cannot exceed ${MAX_LINE_QTY} per item`),
          })
          .strict(),
      )
      .min(1, 'Order must contain at least one item')
      .max(MAX_CART_LINES, `Order cannot exceed ${MAX_CART_LINES} distinct items`),
    codes: z
      .array(z.string().trim().toUpperCase().min(1).max(30))
      .max(MAX_PROMO_CODES, `At most ${MAX_PROMO_CODES} promo codes per order`)
      .default([]),
    quoteId: z.string().uuid('quoteId must be a quote id from /pricing/quote').optional(),
    paymentMethod: z.enum(PAYMENT_METHODS).optional(),
    address: AddressSchema,
  })
  .strict();
export type CreateOrderInput = z.infer<typeof CreateOrderSchema>;

export const BulkTransitionSchema = z
  .object({
    ids: z.array(z.string()).min(1, 'At least one order ID is required').max(100, 'Cannot process more than 100 orders at once'),
    to: z.enum(ORDER_STATUSES, { required_error: 'Target status is required', invalid_type_error: 'Invalid order status' }),
  })
  .strict();
export type BulkTransitionInput = z.infer<typeof BulkTransitionSchema>;

export interface BulkTransitionResult {
  updated: number;
  /** Orders left as they were: by order number when the order exists, by id when it does not. */
  rejected: { id: string; reason: string }[];
}

interface OrderItem {
  productId: string;
  title: string;
  image: string;
  /** List price per unit at the time of purchase. */
  price: Paise;
  size: string;
  qty: number;
  slug: string;
  markdownPerUnit: Paise;
  /** Every promotion's share of this line, allocated to the paisa. */
  discounts: LineDiscount[];
  /** What the customer paid for this line, excluding shipping. */
  lineTotal: Paise;
  refundedQty: number;
  refundedAmount: Paise;
}

export interface OrderPricingStages {
  listSubtotal: Paise;
  markdownTotal: Paise;
  bundleDiscount: Paise;
  cartDiscount: Paise;
  codeDiscount: Paise;
  shipping: Paise;
  shippingDiscount: Paise;
  total: Paise;
  totalSavings: Paise;
}

/** How the order was priced: the promotion versions applied and what each pricing stage contributed. */
export interface OrderPricing {
  quoteId?: string;
  codes: string[];
  applied: AppliedPromotion[];
  stages: OrderPricingStages;
  optimizer: OptimizerReport;
  explanations: string[];
}

export interface StatusEvent {
  from: OrderStatus | null;
  to: OrderStatus;
  by: string;
  note: string;
  at: string;
}

export const PAYMENT_MODES = ['demo', 'razorpay'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

/** `GET /payments/config`: which gateway takes payments, and its public key. */
export interface PaymentsConfig {
  mode: PaymentMode;
  keyId: string | null;
}

/** `POST /payments/create`: what the browser needs to collect payment for an order. */
export type PaymentSetup =
  | { mode: 'demo'; orderId: string; amount: Paise }
  | { mode: 'razorpay'; keyId: string | null; amount: Paise; currency: string; razorpayOrderId?: string; orderId: string };

interface OrderPayment {
  provider: string;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  status: string;
  capturedAt?: string;
}

export const REFUND_STATES = ['requested', 'processing', 'pending', 'processed', 'failed'] as const;
export type RefundState = (typeof REFUND_STATES)[number];

/** A refund in one of these states is still on its way to the customer. */
export const OPEN_REFUND_STATES: readonly RefundState[] = ['requested', 'processing', 'pending'];

export const REFUND_KINDS = ['full', 'partial'] as const;
export type RefundKind = (typeof REFUND_KINDS)[number];

export interface OrderRefundLine {
  productId: string;
  size: string;
  qty: number;
  amount: Paise;
}

interface OrderRefund {
  id: string;
  kind: RefundKind;
  status: RefundState;
  /** Lines plus shipping; shipping is only refunded by the refund that completes a full refund. */
  amount: Paise;
  lines: OrderRefundLine[];
  shippingAmount: Paise;
  reason: string;
  requestedBy: string;
  requestedAt: string;
  previousStatus: OrderStatus;
  gatewayRefundId?: string;
  completedAt?: string;
  failureReason?: string;
}

export interface Order {
  _id: string;
  orderNumber: string;
  userId: string;
  items: OrderItem[];
  address: Address;
  subtotal: Paise;
  shipping: Paise;
  discount: Paise;
  /** Only on orders placed before promotions replaced coupons. */
  couponCode?: string;
  total: Paise;
  pricing?: OrderPricing;
  status: OrderStatus;
  statusHistory: StatusEvent[];
  payment: OrderPayment;
  refunds: OrderRefund[];
  refundedAmount: Paise;
  paidAt?: string;
  deliveredAt?: string;
  reservedUntil?: string;
  createdAt: string;
}

/** `GET /admin/orders`: one page of orders, newest first. */
export interface AdminOrdersPage<O = Order> {
  orders: O[];
  total: number;
  page: number;
  pages: number;
}
