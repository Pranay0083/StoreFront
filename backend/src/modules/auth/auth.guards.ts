import { isStaff, type Permission } from '@storefront/contracts';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ForbiddenError, UnauthorizedError } from '../../core/errors';
import { withAccess } from '../../core/http/access';
import { ACCESS_COOKIE } from '../../core/http/cookies';
import type { AuthUser } from '../../core/http/types';
import type { AuthService } from './auth.service';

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

export class AuthGuards {
  constructor(private readonly auth: AuthService) {}

  /** Authenticates once per request; stacked guards reuse the resolved user. */
  private async resolve(req: Request): Promise<AuthUser> {
    req.user ??= await this.auth.authenticate(extractToken(req));
    return req.user;
  }

  readonly requireAuth: RequestHandler = withAccess(
    async (req: Request, _res: Response, next: NextFunction) => {
      await this.resolve(req);
      next();
    },
    { authentication: 'required' },
  );

  /** A missing, expired or revoked token means a guest; anything else (e.g. the database being down) is still an error. */
  readonly optionalAuth: RequestHandler = withAccess(
    async (req: Request, _res: Response, next: NextFunction) => {
      try {
        await this.resolve(req);
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) throw err;
        req.user = undefined;
      }
      next();
    },
    { authentication: 'optional' },
  );

  /** Any back-office role; pair with `requirePermission` for the specific capability. */
  readonly requireStaff: RequestHandler = withAccess(
    async (req: Request, _res: Response, next: NextFunction) => {
      const user = await this.resolve(req);
      if (!isStaff(user.role)) throw new ForbiddenError('Staff access required');
      grant(req, []);
      next();
    },
    { authentication: 'required' },
  );

  /** Requires every listed permission. */
  requirePermission(...required: [Permission, ...Permission[]]): RequestHandler {
    const guard = async (req: Request, _res: Response, next: NextFunction) => {
      const user = await this.resolve(req);
      const missing = required.find(p => !user.permissions.includes(p));
      if (missing) throw new ForbiddenError(`Missing permission: ${missing}`);
      grant(req, required);
      next();
    };
    return withAccess(guard, { authentication: 'required', permissions: required });
  }
}
