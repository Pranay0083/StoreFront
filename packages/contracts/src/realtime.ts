export const REALTIME_STREAMS = ['orders', 'admin-orders', 'stock'] as const;
export type RealtimeStream = (typeof REALTIME_STREAMS)[number];

export const REALTIME_EVENTS = ['order.status', 'order.placed', 'order.paid', 'stock.low'] as const;
export type RealtimeEvent = (typeof REALTIME_EVENTS)[number];
