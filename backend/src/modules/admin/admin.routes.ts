import {
  AdminUsersQuerySchema,
  AuditLogQuerySchema,
  BulkTransitionSchema,
  IdParamsSchema,
  RefundRequestSchema,
  UpdateUserRoleSchema,
} from '@storefront/contracts';
import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { requirePermission, requireStaff } from '../auth/auth.guards';
import * as controller from './admin.controller';
import { AdminOrdersQuerySchema, LowStockQuerySchema, RevenueQuerySchema } from './admin.schemas';
import * as staff from './staff.controller';

export function adminRoutes(): Router {
  const router = Router();
  const dashboard = requirePermission('dashboard:read');
  router.use(requireStaff);
  router.get('/stats', dashboard, handler(controller.stats));
  router.get('/revenue-by-day', dashboard, validate({ query: RevenueQuerySchema }), handler(controller.revenueByDay));
  router.get('/funnel', dashboard, handler(controller.funnel));
  router.get('/top-products', dashboard, handler(controller.topProducts));
  router.get('/low-stock', dashboard, validate({ query: LowStockQuerySchema }), handler(controller.lowStock));
  router.get('/orders', requirePermission('orders:read'), validate({ query: AdminOrdersQuerySchema }), handler(controller.orders));
  router.post(
    '/orders/bulk-transition',
    requirePermission('orders:manage'),
    validate({ body: BulkTransitionSchema }),
    handler(controller.bulkTransition),
  );
  router.post(
    '/orders/:id/refund',
    requirePermission('orders:manage'),
    validate({ params: IdParamsSchema, body: RefundRequestSchema }),
    handler(controller.refundOrder),
  );
  router.get('/conversations', requirePermission('chats:read'), handler(controller.conversations));
  router.get('/audit-log', requirePermission('audit:read'), validate({ query: AuditLogQuerySchema }), handler(staff.auditLog));
  router.get('/users', requirePermission('users:manage'), validate({ query: AdminUsersQuerySchema }), handler(staff.users));
  router.patch(
    '/users/:id/role',
    requirePermission('users:manage'),
    validate({ params: IdParamsSchema, body: UpdateUserRoleSchema }),
    handler(staff.updateRole),
  );
  return router;
}
