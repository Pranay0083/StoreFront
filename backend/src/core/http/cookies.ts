import type { CookieOptions, Response } from 'express';
import { config, type Env } from '../config/env';
import { API_PREFIX } from './paths';

export const ACCESS_COOKIE = 'access_token';
export const REFRESH_COOKIE = 'refresh_token';
export const CSRF_COOKIE = 'csrf_token';
/** The refresh token is only ever sent to the auth endpoints that consume it. */
const REFRESH_COOKIE_PATH = `${API_PREFIX}/auth`;

type CookieEnv = Pick<Env, 'NODE_ENV' | 'COOKIE_SAMESITE' | 'COOKIE_SECURE' | 'COOKIE_DOMAIN'>;

/**
 * Production defaults to SameSite=None; Secure because the storefront and API live on different
 * sites; elsewhere Lax over plain HTTP so local development works without TLS.
 */
export function cookieBase(env: CookieEnv = config()): CookieOptions {
  const sameSite = env.COOKIE_SAMESITE ?? (env.NODE_ENV === 'production' ? 'none' : 'lax');
  const secure = env.COOKIE_SECURE ?? (sameSite === 'none' || env.NODE_ENV === 'production');
  return { sameSite, secure, path: '/', ...(env.COOKIE_DOMAIN && { domain: env.COOKIE_DOMAIN }) };
}

export const accessCookieOptions = (maxAge: number): CookieOptions => ({ ...cookieBase(), httpOnly: true, maxAge });

export const refreshCookieOptions = (maxAge: number): CookieOptions => ({
  ...cookieBase(),
  httpOnly: true,
  path: REFRESH_COOKIE_PATH,
  maxAge,
});

/** Readable by same-site scripts; cross-site clients get the value from the response body instead. */
export const csrfCookieOptions = (): CookieOptions => ({ ...cookieBase(), httpOnly: false });

export function clearAuthCookies(res: Response): void {
  const base = cookieBase();
  res.clearCookie(ACCESS_COOKIE, base);
  res.clearCookie(REFRESH_COOKIE, { ...base, path: REFRESH_COOKIE_PATH });
  res.clearCookie(REFRESH_COOKIE, base);
}
