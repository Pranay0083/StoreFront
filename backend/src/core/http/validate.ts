import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodError, ZodTypeAny } from 'zod';
import { ValidationError } from '../errors';

export interface Schemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

const toDetails = (error: ZodError, prefix?: string) =>
  error.issues.map(i => ({ path: [prefix, ...i.path].filter(p => p !== undefined).join('.'), message: i.message }));

const declared = new WeakMap<RequestHandler, Schemas>();

export function validate(schemas: Schemas): RequestHandler {
  const handler = (req: Request, _res: Response, next: NextFunction): void => {
    const details = [];
    for (const key of ['params', 'query', 'body'] as const) {
      const schema = schemas[key];
      if (!schema) continue;
      const result = schema.safeParse(req[key] ?? {});
      if (!result.success) {
        details.push(...toDetails(result.error, key === 'body' ? undefined : key));
        continue;
      }
      // Express 5 exposes req.query as a getter, so parsed values are installed as own properties.
      Object.defineProperty(req, key, { value: result.data, writable: true, configurable: true, enumerable: true });
    }
    if (details.length) return next(new ValidationError(details));
    next();
  };
  declared.set(handler, schemas);
  return handler;
}

/** The schemas a `validate()` middleware checks, so the OpenAPI generator can describe its route. */
export function schemasOf(handler: RequestHandler): Schemas | undefined {
  return declared.get(handler);
}
