import { isStaff, type Permission } from '@storefront/contracts';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ForbiddenError, UnauthorizedError } from '../../core/errors';
import { withAccess } from '../../core/http/access';
import { ACCESS_COOKIE } from '../../core/http/cookies';
import type { AuthUser } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import { authenticate } from './auth.service';

const log = moduleLogger('auth.guards');

/** An explicit Bearer header wins over cookies so API clients are never mistaken for a browser session. */
function extractToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  return req.cookies?.[ACCESS_COOKIE] as string | undefined;
}

/** Records the staff grant on the request; the audit trail logs every mutating request that carries one. */
function grant(req: Request, permissions: Permission[]): void {
  req.authz = { permissions: [...new Set([...(req.authz?.permissions ?? []), ...permissions])] };
}

/** Authenticates once per request; stacked guards reuse the resolved user. */
async function resolve(req: Request): Promise<AuthUser> {
  if (req.user) return req.user;
  const source = req.headers.authorization?.startsWith('Bearer ') ? 'bearer' : req.cookies?.[ACCESS_COOKIE] ? 'cookie' : 'none';
  log.debug({ method: req.method, path: req.originalUrl, source }, 'Guard: authenticating the request');
  req.user = await authenticate(extractToken(req));
  return req.user;
}

export const requireAuth: RequestHandler = withAccess(
  async (req: Request, _res: Response, next: NextFunction) => {
    await resolve(req);
    next();
  },
  { authentication: 'required' },
);

/** A missing, expired or revoked token means a guest; anything else (e.g. the database being down) is still an error. */
export const optionalAuth: RequestHandler = withAccess(
  async (req: Request, _res: Response, next: NextFunction) => {
    try {
      await resolve(req);
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) throw err;
      log.debug({ reason: err.message }, 'Guard: continuing as a guest');
      req.user = undefined;
    }
    next();
  },
  { authentication: 'optional' },
);

/** Any back-office role; pair with `requirePermission` for the specific capability. */
export const requireStaff: RequestHandler = withAccess(
  async (req: Request, _res: Response, next: NextFunction) => {
    const user = await resolve(req);
    if (!isStaff(user.role)) {
      log.debug({ userId: user.id, role: user.role }, 'Guard: rejected, staff access required');
      throw new ForbiddenError('Staff access required');
    }
    grant(req, []);
    next();
  },
  { authentication: 'required' },
);

/** Requires every listed permission. */
export function requirePermission(...required: [Permission, ...Permission[]]): RequestHandler {
  const guard = async (req: Request, _res: Response, next: NextFunction) => {
    const user = await resolve(req);
    const missing = required.find(p => !user.permissions.includes(p));
    if (missing) {
      log.debug({ userId: user.id, role: user.role, missing }, 'Guard: rejected, missing permission');
      throw new ForbiddenError(`Missing permission: ${missing}`);
    }
    grant(req, required);
    next();
  };
  return withAccess(guard, { authentication: 'required', permissions: required });
}

/**
 * Transitional: routes files that are not migrated yet still receive the guards as one argument.
 * Delete this once every routes file imports the guards directly.
 */
export const authGuards = { requireAuth, optionalAuth, requireStaff, requirePermission };
export type AuthGuards = typeof authGuards;
