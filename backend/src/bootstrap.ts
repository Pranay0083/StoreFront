import type { Server } from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { buildApp, probes } from './app';
import { loadEnv } from './core/config/env';
import { buildContainer } from './core/container';
import { buildInfrastructure, runsJobsInProcess } from './core/infrastructure';
import { logger } from './core/logger';
import { closeHttpServer, GracefulShutdown } from './core/runtime/graceful-shutdown';
import { SERVICE_NAMES, type ServiceRole } from './core/service';
import { nameTracedService, shutdownTracing, tracingEnabled } from './instrumentation';
import * as auditService from './modules/admin/audit.service';
import { realtimeHub } from './modules/realtime/realtime.hub';

/**
 * The API serves HTTP and, without a shared queue, also does the background work; the worker only
 * does background work and serves probes. Everything else about starting and stopping is the same.
 */
export async function run(role: ServiceRole): Promise<void> {
  nameTracedService(SERVICE_NAMES[role]);
  try {
    const env = loadEnv();
    if (env.JWT_SECRETS_DERIVED) logger.warn('Deriving token keys from legacy JWT_SECRET; set JWT_ACCESS_SECRET and JWT_REFRESH_SECRET');
    const infra = buildInfrastructure(env, { tracing: tracingEnabled });
    if (role === 'worker' && !infra.sharedQueue) {
      throw new Error('The worker needs REDIS_URL to share a queue with the API. Without Redis the API runs jobs in-process.');
    }
    await mongoose.connect(env.MONGO_URL, { dbName: env.DB_NAME });
    logger.info({ db: env.DB_NAME }, 'Connected to MongoDB');

    const container = buildContainer(env, infra);
    const consumes = role === 'worker' || runsJobsInProcess(env, infra);
    if (consumes) await container.background.start();
    logger.info({ queue: infra.queue.kind, jobs: consumes ? 'in-process' : 'external worker' }, 'Background processing configured');

    const port = role === 'api' ? env.PORT : env.WORKER_PORT;
    const app = role === 'api' ? buildApp(container) : express().disable('x-powered-by').use(probes(container));
    const server: Server = app.listen(port, env.HOST, () => logger.info(`${SERVICE_NAMES[role]} listening on ${env.HOST}:${port}`));

    new GracefulShutdown(logger, env.SHUTDOWN_TIMEOUT_MS)
      .onBegin(() => container.health.markDraining())
      .add('realtime streams', () => realtimeHub().close())
      .add('http server', () => closeHttpServer(server))
      .add('audit log', () => auditService.flush())
      .add('background work', () => (consumes ? container.background.stop() : undefined))
      .add('infrastructure', () => infra.close())
      .add('mongodb', () => mongoose.disconnect())
      .add('tracing', () => shutdownTracing())
      .listen();
  } catch (err) {
    console.error(`[fatal] Failed to start ${SERVICE_NAMES[role]}\n`, err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
