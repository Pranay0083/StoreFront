import cookieParser from 'cookie-parser';
import express, { Router } from 'express';
import pinoHttp from 'pino-http';

import { buildHttp, type Container, type Http } from './core/container';
import { errorHandler, notFoundHandler } from './core/http/error-handler';
import { API_PREFIX } from './core/http/paths';
import { corsPolicy, securityHeaders } from './core/http/security';
import { logger } from './core/logger';
import { metricsHandler, routePrefix } from './core/observability/metrics';
import { requestIdMiddleware } from './core/request-context';
import { PROBE_PATHS, SERVICE_NAMES } from './core/service';

/** Liveness, readiness and the metrics scrape: served by every process, ahead of the API's own middleware. */
export function probes(container: Container): Router {
  return Router().use(container.health.routes()).get(PROBE_PATHS.metrics, metricsHandler(container.metrics, container.env.METRICS_TOKEN));
}

export function buildApp(container: Container, http: Http = buildHttp(container)) {
  const { env } = container;
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  app.use(requestIdMiddleware);
  app.use(container.metrics.httpMiddleware());
  app.use(probes(container));
  app.use(securityHeaders(env));
  // One line per request ("POST /api/v1/orders 201 893ms"). Headers are left out: they were most of
  // the noise, and they carry credentials.
  app.use(
    pinoHttp({
      logger,
      genReqId: req => (req as express.Request).requestId ?? '',
      serializers: { req: () => undefined, res: () => undefined },
      customAttributeKeys: { responseTime: 'ms' },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
      customSuccessMessage: (req, res, ms) => `${req.method} ${req.originalUrl ?? req.url} ${res.statusCode} ${Math.round(ms)}ms`,
      customErrorMessage: (req, res, err) => `${req.method} ${req.originalUrl ?? req.url} ${res.statusCode} ${err.message}`,
    }),
  );

  app.use(corsPolicy(env, path => path.startsWith(API_PREFIX) && http.routes.ownsCors(path.slice(API_PREFIX.length))));
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());

  const api = express.Router();
  api.use(http.rateLimit);
  api.get('/', (_req, res) => res.json({ status: 'ok', service: SERVICE_NAMES.api }));
  api.use(http.auditTrail);
  for (const { path, router } of http.routes.mountOrder) api.use(path, routePrefix(`${API_PREFIX}${path}`), router);

  app.use(API_PREFIX, api);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
