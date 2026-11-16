import { useQuery } from '@tanstack/react-query';
import type { Order, OrderStatus } from '@storefront/contracts';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query';

export interface AdminOrdersPage {
  orders: Order[];
  total: number;
  page: number;
  pages: number;
  transitions: Readonly<Record<OrderStatus, readonly OrderStatus[]>>;
}

export const fetchAdminOrders = (params: Record<string, string>) => api<AdminOrdersPage>(`/admin/orders?${new URLSearchParams(params)}`);

/** The first page of one status's queue; its `total` is the queue's size. The nav, the overview and the orders screen share it. */
export function useOrderQueue(status: OrderStatus, enabled = true) {
  const params = { page: '1', status };
  return useQuery({ queryKey: queryKeys.admin.orders(params), queryFn: () => fetchAdminOrders(params), enabled });
}
