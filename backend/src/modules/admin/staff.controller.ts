import type { AdminUsersQuery, AuditLogQuery, UpdateUserRoleInput } from '@storefront/contracts';
import type { Response } from 'express';
import { annotateAudit } from '../../core/http/audit-annotation';
import type { AuthedReq, IdParams, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as adminUsers from './admin-users.service';
import * as audit from './audit.service';

const log = moduleLogger('admin.http');

export const auditLog = async (req: Req<unknown, AuditLogQuery>, res: Response) => {
  log.debug({ limit: req.query.limit }, 'HTTP GET /admin/audit-log: request received');
  res.json(await audit.list(req.query));
};

export const users = async (req: Req<unknown, AdminUsersQuery>, res: Response) => {
  log.debug({ page: req.query.page, role: req.query.role ?? null }, 'HTTP GET /admin/users: request received');
  res.json(await adminUsers.list(req.query));
};

export const updateRole = async (req: AuthedReq<UpdateUserRoleInput, unknown, IdParams>, res: Response) => {
  log.debug({ actorId: req.user.id, userId: req.params.id, role: req.body.role }, 'HTTP PATCH /admin/users/:id/role: request received');
  const { user, previous } = await adminUsers.changeRole(req.user, req.params.id, req.body.role);
  annotateAudit(res, { targets: [user.id], changes: { role: { from: previous, to: user.role }, email: user.email } });
  res.json({ user });
};
