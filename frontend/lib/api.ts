import { ERROR_CODES } from '@storefront/contracts';
import { local } from '@/lib/storage';

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isServer = typeof window === 'undefined';
/** The server reaches the API on its internal address when it has one; the browser always uses the public one. */
const API_ORIGIN = (isServer && process.env.INTERNAL_API_URL) || process.env.NEXT_PUBLIC_API_URL || '';

export const apiUrl = (path: string) => `${API_ORIGIN}/api/v1${path}`;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Successful calls to these leave the browser holding a refresh cookie. */
const SESSION_STARTS = ['/auth/login', '/auth/register', '/auth/refresh'];
/** Endpoints that must never trigger a silent refresh-and-retry. */
const NO_REFRESH = [...SESSION_STARTS, '/auth/logout', '/auth/csrf'];

// The API may live on another site, so the CSRF cookie is not readable here; the token is
// taken from response bodies and kept in memory instead.
let csrfToken: string | null = null;
let csrfRequest: Promise<string> | null = null;
let refreshRequest: Promise<boolean> | null = null;

/** Hint (not a credential) that a refresh cookie probably exists, so guests skip a pointless refresh. */
const SESSION_HINT = 'sf_has_session';
const sessionHint = {
  get: () => local.get(SESSION_HINT) === '1',
  set: (on: boolean) => (on ? local.set(SESSION_HINT, '1') : local.remove(SESSION_HINT)),
};

async function ensureCsrfToken(): Promise<string> {
  if (csrfToken) return csrfToken;
  csrfRequest ??= fetch(apiUrl('/auth/csrf'), { credentials: 'include' })
    .then(r => r.json())
    .then((d: { csrfToken: string }) => (csrfToken = d.csrfToken))
    .finally(() => (csrfRequest = null));
  return csrfRequest;
}

/** Single-flight: concurrent 401s share one refresh so the rotated token is not replayed. */
function refreshSession(): Promise<boolean> {
  refreshRequest ??= api('/auth/refresh', { method: 'POST' })
    .then(() => true)
    .catch(() => {
      sessionHint.set(false);
      return false;
    })
    .finally(() => (refreshRequest = null));
  return refreshRequest;
}

/** Error bodies are JSON; an empty or non-JSON body (a proxy's error page) reads as no detail. */
const parseJson = (text: string): Record<string, unknown> => {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
};

export interface ApiOptions extends RequestInit {
  /** `text` returns the body as a string (e.g. a CSV report); errors are still read as JSON. */
  as?: 'json' | 'text';
}

/**
 * Every browser and server call to the API: JSON or FormData bodies, the CSRF token on writes, one
 * retry with a fresh token when it went stale, and one silent refresh when the access token expired.
 */
export async function api<T = unknown>(path: string, options: ApiOptions = {}, retry = true): Promise<T> {
  const { as = 'json', ...init } = options;
  const method = (init.method || 'GET').toUpperCase();
  const headers: Record<string, string> = { ...((init.headers as Record<string, string>) || {}) };
  // A FormData body sets its own multipart boundary.
  if (!(init.body instanceof FormData)) headers['Content-Type'] ??= 'application/json';
  if (!isServer && !SAFE_METHODS.has(method)) headers['X-CSRF-Token'] = await ensureCsrfToken();

  const res = await fetch(apiUrl(path), { credentials: 'include', ...init, headers });
  const text = await res.text();
  const data = as === 'text' && res.ok ? {} : parseJson(text);
  if (typeof data.csrfToken === 'string') csrfToken = data.csrfToken;
  if (!isServer && res.ok && SESSION_STARTS.includes(path)) sessionHint.set(true);
  if (!isServer && path === '/auth/logout') sessionHint.set(false);

  if (!res.ok) {
    if (retry && !isServer) {
      if (res.status === 403 && data.code === ERROR_CODES.CSRF_INVALID) {
        csrfToken = null;
        return api<T>(path, options, false);
      }
      if (res.status === 401 && !NO_REFRESH.includes(path) && sessionHint.get() && (await refreshSession())) {
        return api<T>(path, options, false);
      }
    }
    const message = typeof data.error === 'string' ? data.error : 'Something went wrong';
    throw new ApiError(message, res.status, typeof data.code === 'string' ? data.code : undefined);
  }
  return (as === 'text' ? text : data) as T;
}

/**
 * The signed-in user, or null for guests. A guest is not an error (no 401 in the console); when the
 * access token has expired but a session is likely, the refresh token is tried once. A network or
 * server failure throws, so it is never mistaken for a guest.
 */
export async function loadSession<U>(): Promise<U | null> {
  const first = await api<{ user: U | null }>('/auth/session');
  if (first.user || isServer || !sessionHint.get()) return first.user;
  return (await refreshSession()) ? (await api<{ user: U | null }>('/auth/session')).user : null;
}

/** Streaming POST (e.g. Server-Sent Events) with the same credentials and CSRF header as `api`. */
export async function apiStream(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (!isServer) headers['X-CSRF-Token'] = await ensureCsrfToken();
  return fetch(apiUrl(path), { method: 'POST', credentials: 'include', headers, body: JSON.stringify(body), signal });
}

export const errorMessage = (e: unknown, fallback = 'Something went wrong') => (e instanceof Error && e.message ? e.message : fallback);
