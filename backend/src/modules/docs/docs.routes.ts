import { Router, type NextFunction, type Request, type Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { generateOpenApi, type OpenApiDocument } from '../../core/http/openapi';
import { API_PREFIX } from '../../core/http/paths';
import type { RouteMount } from '../../core/http/routes';
import { moduleLogger } from '../../core/logger';

const log = moduleLogger('docs.http');

export function apiSpec(mounts: readonly RouteMount[]): OpenApiDocument {
  return generateOpenApi(mounts, { title: 'STOREFRONT API', version: '1.0.0', serverUrl: API_PREFIX });
}

/** The spec is built on first request, once every module's routes are mounted. */
export function openApiRoutes(spec: () => OpenApiDocument): Router {
  let cached: OpenApiDocument | undefined;
  const router = Router();
  router.get('/', (_req: Request, res: Response) => {
    log.debug({ cached: !!cached }, 'HTTP GET /openapi.json: request received');
    if (!cached) {
      const started = Date.now();
      cached = spec();
      log.debug({ paths: Object.keys(cached.paths).length, ms: Date.now() - started }, 'OpenAPI: built the spec from the mounted routes');
    }
    res.set('Cache-Control', 'public, max-age=300');
    res.json(cached);
  });
  return router;
}

const DOCS_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

/** Swagger UI needs its own scripts and styles, so this page relaxes the API's deny-all CSP. */
export function docsUiRoutes(specUrl: string): Router {
  const router = Router();
  router.use((req: Request, res: Response, next: NextFunction) => {
    log.debug({ path: req.path }, 'HTTP GET /docs: serving Swagger UI with its own CSP');
    res.setHeader('Content-Security-Policy', DOCS_CSP);
    // Swagger UI loads its assets relative to the page, which only resolves under a trailing slash.
    if (req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(301, `${req.originalUrl.split('?')[0]}/`);
    next();
  });
  router.use(swaggerUi.serveFiles(undefined, { swaggerOptions: { url: specUrl } }));
  router.get('/', swaggerUi.setup(undefined, { customSiteTitle: 'STOREFRONT API', swaggerOptions: { url: specUrl } }));
  return router;
}
