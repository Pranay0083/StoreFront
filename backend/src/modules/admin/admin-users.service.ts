import type { AdminUser, AdminUserPage, AdminUsersQuery, Role } from '@storefront/contracts';
import { ConflictError, NotFoundError } from '../../core/errors';
import type { AuthUser } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as users from '../auth/user.repository';
import type { UserProfile } from '../auth/user.repository';

const log = moduleLogger('admin.users');

const PAGE_SIZE = 20;

const toAdminUser = (u: UserProfile): AdminUser => ({ ...u, createdAt: u.createdAt.toISOString() });

export async function list(query: AdminUsersQuery): Promise<AdminUserPage> {
  log.debug({ hasQuery: !!query.q, role: query.role ?? null, page: query.page }, 'Users: searching accounts');
  const { users: found, total } = await users.search({ q: query.q, role: query.role }, query.page, PAGE_SIZE);
  log.debug({ found: found.length, total }, 'Users: page ready');
  return { users: found.map(toAdminUser), total, page: query.page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

export async function changeRole(actor: AuthUser, userId: string, role: Role): Promise<{ user: AdminUser; previous: Role }> {
  log.debug({ actorId: actor.id, userId, role }, 'Change role: got the request');
  if (actor.id === userId) {
    log.debug({ actorId: actor.id }, 'Change role: rejected, staff cannot change their own role');
    throw new ConflictError('You cannot change your own role');
  }
  const user = await users.findProfile(userId);
  if (!user) throw new NotFoundError('User not found');
  if (user.role === role) {
    log.debug({ userId, role }, 'Change role: nothing to do, the user already has this role');
    return { user: toAdminUser(user), previous: role };
  }
  if (user.role === 'admin' && (await users.countByRole('admin')) <= 1) {
    log.debug({ userId }, 'Change role: rejected, this is the last admin');
    throw new ConflictError('At least one admin is required');
  }
  const updated = await users.setRole(userId, role);
  if (!updated) throw new NotFoundError('User not found');
  log.info({ actorId: actor.id, userId, from: user.role, to: role }, 'User role changed');
  return { user: toAdminUser(updated), previous: user.role };
}
