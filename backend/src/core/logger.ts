import { trace } from '@opentelemetry/api';
import pino from 'pino';
import { loadLoggingEnv } from './config/env';
import { requestContext } from './request-context';

const { NODE_ENV, LOG_LEVEL } = loadLoggingEnv();

/**
 * The request logger no longer records headers, but if one is ever logged again it must not leak
 * session credentials (JWT cookies, Bearer tokens) or the webhook signature.
 */
const REDACTED_HEADERS = [
  'req.headers.cookie',
  'req.headers.authorization',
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
  // Development: one line per entry, "17:04:21 INFO [orders] Order created {orderId: …}".
  transport:
    NODE_ENV === 'development'
      ? {
          target: 'pino-pretty',
          options: {
            colorize: true,
            singleLine: true,
            translateTime: 'SYS:HH:MM:ss',
            ignore: 'pid,hostname,module,requestId,ms',
            messageFormat: '{if module}[{module}] {end}{msg}',
          },
        }
      : undefined,
});

/** A logger whose lines carry `module: <name>`, so one module's steps can be filtered out of the stream. */
export const moduleLogger = (name: string) => logger.child({ module: name });
