import type { ChangePasswordInput, LoginInput, RegisterInput } from '@storefront/contracts';
import type { Request, Response } from 'express';
import { ACCESS_COOKIE, accessCookieOptions, clearAuthCookies, REFRESH_COOKIE, refreshCookieOptions } from '../../core/http/cookies';
import { issueCsrfToken } from '../../core/http/csrf';
import type { AuthedReq, IdParams, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as auth from './auth.service';
import type { ClientMeta, Session } from './auth.service';
import { ACCESS_TOKEN_TTL_MS } from './token.service';

const log = moduleLogger('auth.http');

type AnyReq = Pick<Request, 'ip' | 'cookies' | 'get'>;

const clientMeta = (req: AnyReq): ClientMeta => ({ ip: req.ip, userAgent: req.get('user-agent') });
const refreshCookie = (req: AnyReq) => req.cookies?.[REFRESH_COOKIE] as string | undefined;

function setAuthCookies(res: Response, session: Session) {
  log.debug({ sessionId: session.sessionId, refreshExpiresAt: session.refreshExpiresAt }, 'HTTP: setting the access and refresh cookies');
  res.cookie(ACCESS_COOKIE, session.accessToken, accessCookieOptions(ACCESS_TOKEN_TTL_MS));
  res.cookie(REFRESH_COOKIE, session.refreshToken, refreshCookieOptions(session.refreshExpiresAt.getTime() - Date.now()));
}

export const csrfToken = (req: Request, res: Response) => {
  log.debug('HTTP GET /auth/csrf: issuing a CSRF token');
  res.json({ csrfToken: issueCsrfToken(req, res) });
};

export const register = async (req: Req<RegisterInput>, res: Response) => {
  log.debug({ ip: req.ip }, 'HTTP POST /auth/register: request received');
  const session = await auth.register(req.body, clientMeta(req));
  setAuthCookies(res, session);
  const csrfToken = issueCsrfToken(req as Request, res, { rotate: true });
  log.debug({ userId: session.user.id }, 'HTTP POST /auth/register: responding 201');
  res.status(201).json({ user: session.user, token: session.accessToken, csrfToken });
};

export const login = async (req: Req<LoginInput>, res: Response) => {
  log.debug({ ip: req.ip }, 'HTTP POST /auth/login: request received');
  const session = await auth.login(req.body, clientMeta(req));
  setAuthCookies(res, session);
  const csrfToken = issueCsrfToken(req as Request, res, { rotate: true });
  log.debug({ userId: session.user.id }, 'HTTP POST /auth/login: responding 200');
  res.json({ user: session.user, token: session.accessToken, csrfToken });
};

export const refresh = async (req: Request, res: Response) => {
  log.debug({ hasRefreshCookie: !!refreshCookie(req) }, 'HTTP POST /auth/refresh: request received');
  const session = await auth.refresh(refreshCookie(req), clientMeta(req));
  setAuthCookies(res, session);
  res.json({ user: session.user, csrfToken: issueCsrfToken(req, res) });
};

export const logout = async (req: Request, res: Response) => {
  log.debug({ hasRefreshCookie: !!refreshCookie(req) }, 'HTTP POST /auth/logout: request received');
  await auth.logout(refreshCookie(req));
  clearAuthCookies(res);
  res.json({ ok: true, csrfToken: issueCsrfToken(req, res, { rotate: true }) });
};

export const logoutAll = async (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP POST /auth/logout-all: request received');
  const revoked = await auth.logoutAll(req.user.id);
  clearAuthCookies(res);
  res.json({ ok: true, revoked });
};

export const changePassword = async (req: AuthedReq<ChangePasswordInput>, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP POST /auth/change-password: request received');
  const { accessToken, signedOut } = await auth.changePassword(req.user.id, req.body, refreshCookie(req), clientMeta(req));
  // Access tokens issued before the change stop working, this device's included, so it gets a new one.
  res.cookie(ACCESS_COOKIE, accessToken, accessCookieOptions(ACCESS_TOKEN_TTL_MS));
  log.debug({ userId: req.user.id, signedOut }, 'HTTP POST /auth/change-password: responding 200');
  res.json({ ok: true, token: accessToken, signedOut });
};

export const sessions = async (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP GET /auth/sessions: request received');
  res.json({ sessions: await auth.listSessions(req.user.id, refreshCookie(req)) });
};

export const revokeSession = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, sessionId: req.params.id }, 'HTTP DELETE /auth/sessions/:id: request received');
  await auth.revokeSession(req.user.id, req.params.id);
  res.json({ ok: true });
};

export const me = (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP GET /auth/me: returning the signed-in user');
  res.json({ user: req.user });
};

/** Like `me`, but a guest is a normal answer (200, `user: null`) rather than an error. */
export const session = (req: Request, res: Response) => {
  log.debug({ userId: req.user?.id ?? null }, 'HTTP GET /auth/session: returning the user or null for a guest');
  res.json({ user: req.user ?? null });
};
