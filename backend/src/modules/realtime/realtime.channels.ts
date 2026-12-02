/** Hub channels: one per customer for their own orders, one for staff watching every order, one for stock alerts. */
export const userOrdersChannel = (userId: string) => `orders:user:${userId}`;
export const ADMIN_ORDERS_CHANNEL = 'admin:orders';
export const STOCK_CHANNEL = 'admin:stock';
