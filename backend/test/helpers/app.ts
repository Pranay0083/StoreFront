import type { Express } from 'express';
import mongoose from 'mongoose';
import supertest from 'supertest';
import { beforeAll, beforeEach } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/core/config/env';
import { buildContainer, buildHttp, type Container, type ContainerOverrides } from '../../src/core/container';
import type { RouteTable } from '../../src/core/http/routes';
import { useDatabase } from './db';
import * as cachedCatalog from '../../src/modules/catalog/cached-catalog';
import { promotionCache } from '../../src/modules/pricing/promotion.cache';

export { API_PREFIX as API } from '../../src/core/http/paths';

export interface TestApp {
  app: Express;
  container: Container;
  routes: RouteTable;
  http: () => supertest.Agent;
  /** Delivers pending outbox events and runs due jobs, repeatedly, until nothing is left to do. */
  settle: () => Promise<void>;
}

export function useTestApp(overrides: ContainerOverrides & { env?: Record<string, string> } = {}): TestApp {
  const ctx = {} as TestApp;

  useDatabase();
  beforeAll(async () => {
    await Promise.all(Object.values(mongoose.models).map(m => m.syncIndexes()));
    const { env, ...container } = overrides;
    ctx.container = buildContainer(loadEnv({ ...process.env, ...env }), undefined, container);
    const http = buildHttp(ctx.container);
    ctx.routes = http.routes;
    ctx.app = buildApp(ctx.container, http);
    ctx.http = () => supertest.agent(ctx.app);
    ctx.settle = () => ctx.container.background.drain();
  });

  beforeEach(async () => {
    const collections = await mongoose.connection.db!.collections();
    await Promise.all(collections.map(c => c.deleteMany({})));
    promotionCache().invalidate();
    await cachedCatalog.invalidate();
  });

  return ctx;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
