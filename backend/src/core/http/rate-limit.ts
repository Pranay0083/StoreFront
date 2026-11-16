import type { NextFunction, Request, RequestHandler, Response } from 'express';
import rateLimit, { type Store } from 'express-rate-limit';
import type { Env } from '../config/env';
import { TooManyRequestsError } from '../errors';

/** Supplies the counter store for a policy; `undefined` means the per-process memory store. */
export type RateLimitStoreFactory = (policy: string) => Store | undefined;

export const memoryStores: RateLimitStoreFactory = () => undefined;

export interface RateLimitPolicy {
  windowMs: number;
  limit: number;
  message: string;
}

const MINUTE = 60_000;

/** Budgets per client IP (honouring TRUST_PROXY). Routes name the ones they count against; every request counts against `global`. */
export const RATE_LIMIT_POLICIES = {
  global: { windowMs: MINUTE, limit: 300, message: 'Too many requests, please slow down' },
  auth: { windowMs: 15 * MINUTE, limit: 20, message: 'Too many sign-in attempts from this network, please try again later' },
  session: { windowMs: 15 * MINUTE, limit: 60, message: 'Too many session requests, please try again later' },
  checkout: { windowMs: 10 * MINUTE, limit: 30, message: 'Too many checkout attempts, please wait a few minutes' },
  agentChat: { windowMs: MINUTE, limit: 15, message: 'The shopping assistant is getting a lot of messages from you, please wait a moment' },
  catalogRead: { windowMs: MINUTE, limit: 120, message: 'Too many catalog requests, please slow down' },
  mcp: { windowMs: MINUTE, limit: 60, message: 'Too many MCP requests' },
} satisfies Record<string, RateLimitPolicy>;

export type RateLimitPolicyName = keyof typeof RATE_LIMIT_POLICIES;

/** Policies stack: a request counts against every policy `select` names, in that order. */
export function rateLimiter(
  env: Pick<Env, 'RATE_LIMIT_ENABLED'>,
  select: (req: Request) => readonly string[],
  stores: RateLimitStoreFactory = memoryStores,
  policies: Record<string, RateLimitPolicy> = RATE_LIMIT_POLICIES,
): RequestHandler {
  if (!env.RATE_LIMIT_ENABLED) return (_req, _res, next) => next();
  const limiters = new Map(
    Object.entries(policies).map(([name, policy]) => [
      name,
      rateLimit({
        windowMs: policy.windowMs,
        limit: policy.limit,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        identifier: name,
        store: stores(name),
        handler: (_req, _res, next) => next(new TooManyRequestsError(policy.message)),
      }),
    ]),
  );

  return (req: Request, res: Response, next: NextFunction) => {
    const applicable = select(req).map(name => limiters.get(name)!);
    let i = 0;
    const step = (err?: unknown) => {
      if (err) return next(err);
      const limiter = applicable[i++];
      if (!limiter) return next();
      void limiter(req, res, step);
    };
    step();
  };
}
