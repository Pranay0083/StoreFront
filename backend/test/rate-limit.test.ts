import express from 'express';
import type { Store } from 'express-rate-limit';
import supertest from 'supertest';
import { describe, expect, it } from 'vitest';
import { RATE_LIMIT_POLICIES, rateLimiter } from '../src/core/http/rate-limit';
import { errorHandler } from '../src/core/http/error-handler';
import { API, useTestApp } from './helpers/app';

process.env.RATE_LIMIT_ENABLED = 'true';
const t = useTestApp();

describe('route rate-limit policies', () => {
  it('counts each request against the global budget and the policies its route names', () => {
    const policies = (method: string, path: string) => t.routes.rateLimitPolicies({ method, path });
    expect(policies('POST', '/auth/login')).toEqual(['global', 'auth']);
    expect(policies('POST', '/auth/change-password')).toEqual(['global', 'auth']);
    expect(policies('GET', '/auth/me')).toEqual(['global']);
    expect(policies('POST', '/auth/refresh')).toEqual(['global', 'session']);
    expect(policies('POST', '/orders')).toEqual(['global', 'checkout']);
    expect(policies('POST', '/orders/abc/cancel/')).toEqual(['global', 'checkout']);
    expect(policies('POST', '/payments/verify')).toEqual(['global', 'checkout']);
    expect(policies('POST', '/payments/webhook')).toEqual([]);
    expect(policies('POST', '/agent/chat')).toEqual(['global', 'agentChat']);
    expect(policies('GET', '/products/oxford-shirt')).toEqual(['global', 'catalogRead']);
    expect(policies('GET', '/products/abc/recommendations')).toEqual(['global', 'catalogRead']);
    expect(policies('POST', '/products')).toEqual(['global']);
    expect(policies('POST', '/mcp')).toEqual(['global', 'mcp']);
    expect(policies('GET', '/admin/jobs')).toEqual(['global']);
  });

  it('exempts only the signed webhook and MCP from CSRF', () => {
    expect(t.routes.csrfExempt({ method: 'POST', path: '/payments/webhook' })).toBe(true);
    expect(t.routes.csrfExempt({ method: 'POST', path: '/mcp' })).toBe(true);
    expect(t.routes.csrfExempt({ method: 'POST', path: '/payments/verify' })).toBe(false);
  });
});

describe('rate limiting', () => {
  it('caps sign-in attempts per IP without starving other routes', async () => {
    const { limit } = RATE_LIMIT_POLICIES.auth;
    for (let i = 0; i < limit; i++) {
      await t
        .http()
        .post(`${API}/auth/login`)
        .send({ email: `nobody${i}@test.dev`, password: 'x' })
        .expect(401);
    }
    const blocked = await t.http().post(`${API}/auth/login`).send({ email: 'late@test.dev', password: 'x' }).expect(429);
    expect(blocked.body).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(blocked.headers['ratelimit-policy']).toMatch(/^20;w=900/);

    await t.http().get(`${API}/products`).expect(200);
  });

  it('caps assistant chat messages', async () => {
    const body = { sessionId: 'session-12345', message: 'hi' };
    for (let i = 0; i < RATE_LIMIT_POLICIES.agentChat.limit; i++) {
      expect((await t.http().post(`${API}/agent/chat`).send(body)).status).not.toBe(429);
    }
    await t.http().post(`${API}/agent/chat`).send(body).expect(429);
  });

  it('keeps counters in the injected store', async () => {
    const hits = new Map<string, number>();
    const requested: string[] = [];
    const store = (policy: string): Store => ({
      async increment(key) {
        const n = (hits.get(`${policy}:${key}`) ?? 0) + 1;
        hits.set(`${policy}:${key}`, n);
        return { totalHits: n, resetTime: new Date(Date.now() + 60_000) };
      },
      async decrement() {},
      async resetKey() {},
    });
    const limiter = rateLimiter(
      { RATE_LIMIT_ENABLED: true },
      () => ['tiny'],
      name => (requested.push(name), store(name)),
      { tiny: { windowMs: 60_000, limit: 1, message: 'slow down' } },
    );
    const app = express()
      .use(limiter)
      .get('/', (_q, r) => r.json({ ok: true }))
      .use(errorHandler);

    await supertest(app).get('/').expect(200);
    await supertest(app).get('/').expect(429);
    expect(requested).toEqual(['tiny']);
    expect([...hits.values()]).toEqual([2]);
  });
});
