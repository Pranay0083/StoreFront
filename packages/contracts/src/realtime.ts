import type { Paise } from './money';
import type { StockAlert } from './operations';
import type { OrderStatus } from './orders';

export const REALTIME_STREAMS = ['orders', 'admin-orders', 'stock'] as const;
export type RealtimeStream = (typeof REALTIME_STREAMS)[number];

interface OrderRef {
  orderId: string;
  orderNumber: string;
}

/** What each live event carries. */
export interface RealtimePayloads {
  'order.status': OrderRef & { status: OrderStatus };
  'order.placed': OrderRef & { total: Paise };
  'order.paid': OrderRef & { total: Paise };
  'stock.low': StockAlert;
}
export type RealtimeEvent = keyof RealtimePayloads;

/** The events each stream delivers. */
export const REALTIME_STREAM_EVENTS = {
  orders: ['order.status'],
  'admin-orders': ['order.placed', 'order.paid', 'order.status'],
  stock: ['stock.low'],
} as const satisfies Record<RealtimeStream, readonly RealtimeEvent[]>;
