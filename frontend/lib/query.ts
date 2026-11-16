import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api';

/** Every cached read. Admin keys share the `admin` prefix and each screen's keys share its resource. */
export const queryKeys = {
  cart: ['cart'] as const,
  orders: ['orders'] as const,
  order: (id: string) => ['orders', id] as const,
  reviews: (productId: string) => ['reviews', productId] as const,
  suggest: (q: string) => ['suggest', q] as const,
  products: (params: string) => ['products', params] as const,
  paymentConfig: ['payments', 'config'] as const,
  admin: {
    orders: (params: Record<string, string>) => ['admin', 'orders', params] as const,
    ordersAll: ['admin', 'orders'] as const,
    products: ['admin', 'products'] as const,
    stats: ['admin', 'stats'] as const,
    statsList: (path: string) => ['admin', 'stats', path] as const,
    promotions: (status: string) => ['admin', 'promotions', status] as const,
    promotionsAll: ['admin', 'promotions'] as const,
    promotionVersions: (id: string) => ['admin', 'promotion-versions', id] as const,
    imports: ['admin', 'imports'] as const,
    importErrors: (id: string) => ['admin', 'import-errors', id] as const,
    audit: (target: string) => ['admin', 'audit', target] as const,
    users: (params: Record<string, string>) => ['admin', 'users', params] as const,
    usersAll: ['admin', 'users'] as const,
    staff: ['admin', 'staff'] as const,
    chats: ['admin', 'chats'] as const,
    chatUsage: ['admin', 'chat-usage'] as const,
    experiments: ['admin', 'experiments'] as const,
    experimentResults: (key: string) => ['admin', 'experiment-results', key] as const,
    flags: ['admin', 'flags'] as const,
    jobs: ['admin', 'jobs'] as const,
    deadLetters: (source: string) => ['admin', 'jobs', 'dead-letters', source] as const,
    reconcile: ['admin', 'reconcile'] as const,
  },
};

/** Client errors (4xx) are final; network failures and 5xx get two more tries with backoff. */
const shouldRetry = (failureCount: number, error: unknown) =>
  failureCount < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500);

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, retry: shouldRetry, refetchOnWindowFocus: false },
      mutations: { retry: shouldRetry },
    },
  });
}
