import { trace } from '@opentelemetry/api';
import pino from 'pino';
import { loadLoggingEnv } from './config/env';
import { requestContext } from './request-context';

const { NODE_ENV, LOG_LEVEL } = loadLoggingEnv();

/**
 * The request logger (pino-http) records request and response headers. These carry session
 * credentials (JWT cookies, Bearer tokens, CSRF tokens) and must never reach the log stream.
 */
const REDACTED_HEADERS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'req.headers["x-razorpay-signature"]',
  'res.headers["set-cookie"]',
];

export const logger = pino({
  level: LOG_LEVEL,
  redact: { paths: REDACTED_HEADERS, censor: '[redacted]' },
  mixin() {
    const ctx = requestContext.current();
    const span = trace.getActiveSpan()?.spanContext();
    return {
      ...(ctx && { requestId: ctx.requestId }),
      ...(ctx?.jobId && { jobId: ctx.jobId }),
      ...(span && { traceId: span.traceId, spanId: span.spanId }),
    };
  },
  transport: NODE_ENV === 'development' ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } } : undefined,
});

/** A logger whose lines carry `module: <name>`, so one module's steps can be filtered out of the stream. */
export const moduleLogger = (name: string) => logger.child({ module: name });
