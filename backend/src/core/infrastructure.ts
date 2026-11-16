import { BullMQOtel } from 'bullmq-otel';
import { MemoryLruCache, RedisCache, type CacheProvider } from './cache/cache';
import type { Env } from './config/env';
import { IdempotencyStore, type IdempotencyStorage } from './http/idempotency/idempotency.store';
import { RedisIdempotencyStore } from './http/idempotency/redis-idempotency.store';
import { memoryStores, type RateLimitStoreFactory } from './http/rate-limit';
import { redisRateLimitStores } from './http/redis-rate-limit';
import { logger } from './logger';
import { LocalPubSub, RedisPubSub, type PubSub } from './pubsub';
import { BullMqJobQueue } from './queue/bullmq-job-queue';
import { MongoDeadLetterStore, type DeadLetterStore } from './queue/dead-letter.store';
import type { JobQueue } from './queue/job-queue';
import { Metrics } from './observability/metrics';
import { MemoryJobQueue } from './queue/memory-job-queue';
import { createRedis } from './redis';

/**
 * Every stateful per-process dependency. Redis-backed implementations are chosen when REDIS_URL is
 * set; otherwise single-process in-memory ones, so tests and a Redis-less demo deploy run the same
 * application code.
 */
export interface Infrastructure {
  /** True when the queue and pub/sub reach every process, so a separate worker can consume the jobs. */
  sharedQueue: boolean;
  metrics: Metrics;
  queue: JobQueue;
  deadLetters: DeadLetterStore;
  pubsub: PubSub;
  cache: CacheProvider;
  rateLimitStores: RateLimitStoreFactory;
  idempotency: IdempotencyStorage;
  close(): Promise<void>;
}

export function memoryInfrastructure(): Infrastructure {
  const metrics = new Metrics();
  const deadLetters = new MongoDeadLetterStore();
  const pubsub = new LocalPubSub();
  const queue = new MemoryJobQueue(deadLetters, logger, { observer: metrics.jobObserver() });
  return {
    sharedQueue: false,
    metrics,
    queue,
    deadLetters,
    pubsub,
    cache: new MemoryLruCache(),
    rateLimitStores: memoryStores,
    idempotency: new IdempotencyStore(),
    close: async () => {
      await queue.stop();
      await pubsub.close();
    },
  };
}

export interface InfrastructureOptions {
  /** Links BullMQ producer and consumer spans when the process exports traces. */
  tracing?: boolean;
}

function redisInfrastructure(url: string, prefix: string, options: InfrastructureOptions): Infrastructure {
  const metrics = new Metrics();
  const redis = createRedis(url);
  redis.on('error', err => logger.error({ err }, 'Redis connection error'));
  const deadLetters = new MongoDeadLetterStore();
  const pubsub = new RedisPubSub(redis, logger, `${prefix}:`);
  const telemetry = options.tracing ? new BullMQOtel('storefront-jobs') : undefined;
  const queue = new BullMqJobQueue(redis, deadLetters, logger, { prefix, observer: metrics.jobObserver(), telemetry });
  return {
    sharedQueue: true,
    metrics,
    queue,
    deadLetters,
    pubsub,
    cache: new RedisCache(redis, `${prefix}:cache:`),
    rateLimitStores: redisRateLimitStores(redis, `${prefix}:`),
    idempotency: new RedisIdempotencyStore(redis, `${prefix}:idempotency:`),
    close: async () => {
      await queue.stop();
      await pubsub.close();
      await redis.quit().catch(() => redis.disconnect());
    },
  };
}

export function buildInfrastructure(env: Pick<Env, 'REDIS_URL' | 'QUEUE_PREFIX'>, options: InfrastructureOptions = {}): Infrastructure {
  return env.REDIS_URL ? redisInfrastructure(env.REDIS_URL, env.QUEUE_PREFIX, options) : memoryInfrastructure();
}

/** `auto`: process jobs in the API only when there is no shared queue for a separate worker to drain. */
export function runsJobsInProcess(env: Pick<Env, 'JOBS_IN_PROCESS'>, infra: Pick<Infrastructure, 'sharedQueue'>): boolean {
  if (env.JOBS_IN_PROCESS === 'auto') return !infra.sharedQueue;
  return env.JOBS_IN_PROCESS === 'true';
}
