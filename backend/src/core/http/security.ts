import cors from 'cors';
import type { RequestHandler } from 'express';
import helmet from 'helmet';
import { DEFAULT_FRONTEND_URL, type Env } from '../config/env';
import { REQUEST_ID_HEADER } from '../request-context';
import { IDEMPOTENCY_HEADER } from './idempotency/idempotency.middleware';

type SecurityEnv = Pick<Env, 'NODE_ENV' | 'FRONTEND_URL' | 'CORS_ORIGINS'>;

const DEV_ORIGINS = [DEFAULT_FRONTEND_URL, DEFAULT_FRONTEND_URL.replace('localhost', '127.0.0.1')];

export function allowedOrigins(env: SecurityEnv): string[] {
  if (env.CORS_ORIGINS?.length) return env.CORS_ORIGINS;
  return [env.FRONTEND_URL, ...(env.NODE_ENV === 'production' ? [] : DEV_ORIGINS)];
}

/** The API only ever returns JSON, so the document-level policy can deny everything. */
export function securityHeaders(env: Pick<Env, 'NODE_ENV'>): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
    },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: env.NODE_ENV === 'production' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  });
}

/** Credentialed CORS for an explicit allow-list. Unknown origins get no CORS headers at all. */
export function corsPolicy(env: SecurityEnv, ownCors: (path: string) => boolean): RequestHandler {
  const allowed = new Set(allowedOrigins(env));
  const middleware = cors({
    origin: (origin, done) => done(null, !origin || allowed.has(origin)),
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    // If-Match carries the version for optimistic-concurrency edits (promotions).
    allowedHeaders: ['Content-Type', 'Authorization', 'If-Match', IDEMPOTENCY_HEADER, REQUEST_ID_HEADER],
    exposedHeaders: ['RateLimit', 'RateLimit-Policy', 'Retry-After', REQUEST_ID_HEADER],
    maxAge: 600,
  });
  return (req, res, next) => (ownCors(req.path) ? next() : middleware(req, res, next));
}
