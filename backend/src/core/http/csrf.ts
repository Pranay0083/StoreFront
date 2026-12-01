import { createHmac, randomBytes } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { config } from '../config/env';
import { safeEqual } from '../crypto';
import { CsrfError } from '../errors';
import { moduleLogger } from '../logger';
import { ACCESS_COOKIE, CSRF_COOKIE, csrfCookieOptions, REFRESH_COOKIE } from './cookies';

/*
 * Signed double-submit cookie. A state-changing request that authenticates with cookies must echo
 * the CSRF cookie in the X-CSRF-Token header; a cross-site page can trigger the request (and the
 * browser attaches the cookies) but can neither read the token nor set custom headers.
 */

export const CSRF_HEADER = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const log = moduleLogger('csrf');

const sign = (nonce: string) => createHmac('sha256', config().CSRF_SECRET).update(nonce).digest('base64url');

export function isValidCsrfToken(token: string | undefined): boolean {
  if (!token) return false;
  const [nonce, signature, extra] = token.split('.');
  return !!nonce && !!signature && extra === undefined && safeEqual(signature, sign(nonce));
}

/** Returns the caller's current token, minting a new one when absent, invalid or `rotate` is set. */
export function issueCsrfToken(req: Request, res: Response, { rotate = false } = {}): string {
  const current = req.cookies?.[CSRF_COOKIE] as string | undefined;
  let token = current;
  if (rotate || !isValidCsrfToken(current)) {
    const nonce = randomBytes(32).toString('base64url');
    token = `${nonce}.${sign(nonce)}`;
    log.debug({ reason: rotate ? 'rotate' : current ? 'invalid' : 'missing' }, 'CSRF: minted a new token');
  } else {
    log.debug('CSRF: reusing the current token');
  }
  res.cookie(CSRF_COOKIE, token, csrfCookieOptions());
  return token!;
}

export function csrfMiddleware(exempt: (req: Request) => boolean): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method) || exempt(req)) return next();
    if (req.get('authorization')?.startsWith('Bearer ')) return next();
    const cookieAuthenticated = req.cookies?.[ACCESS_COOKIE] || req.cookies?.[REFRESH_COOKIE];
    if (!cookieAuthenticated) return next();
    const header = req.get(CSRF_HEADER);
    const cookie = req.cookies?.[CSRF_COOKIE] as string | undefined;
    if (!header || !cookie || !safeEqual(header, cookie) || !isValidCsrfToken(cookie)) {
      log.debug({ method: req.method, path: req.path, hasHeader: !!header, hasCookie: !!cookie }, 'CSRF: rejected the request');
      return next(new CsrfError());
    }
    next();
  };
}
