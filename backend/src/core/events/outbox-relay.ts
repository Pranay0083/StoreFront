import type { Logger } from 'pino';
import type { BackgroundPart, Wiring } from '../lifecycle';
import type { PubSub } from '../pubsub';
import type { JobContext, JobQueue } from '../queue/job-queue';
import { requestContext } from '../request-context';
import { backoffDelay } from '../resilience/retry';
import type { DomainEventName } from './domain-events';
import type { EventBus } from './event-bus';
import { OutboxStore } from './outbox.store';
import type { OutboxRecord } from './outbox.model';

export interface RelayOptions {
  pollIntervalMs: number;
  leaseMs: number;
  maxAttempts: number;
  baseBackoffMs: number;
}

export const DEFAULT_RELAY_OPTIONS: RelayOptions = {
  pollIntervalMs: 1_000,
  leaseMs: 30_000,
  maxAttempts: 8,
  baseBackoffMs: 2_000,
};

export const OUTBOX_NOTIFY_CHANNEL = 'outbox:notify';
export const OUTBOX_HANDLER_JOB = 'outbox.handle-event';

/** Hands one claimed outbox record to its subscribers and settles the record. */
export interface OutboxDelivery {
  register?(wiring: Wiring): void;
  deliver(record: OutboxRecord, now: Date): Promise<void>;
}

const retryAt = (record: OutboxRecord, now: Date, options: RelayOptions) =>
  new Date(now.getTime() + backoffDelay(record.attempts, { baseDelayMs: options.baseBackoffMs, maxDelayMs: Infinity, jitter: 'none' }));

const handlersOf = (bus: EventBus, record: OutboxRecord) => bus.handlersFor(record.name as DomainEventName);

/**
 * Claims committed outbox events one at a time and hands each to its delivery. It polls, and is
 * also woken over pub/sub so an event committed by one process is picked up promptly by whichever
 * process runs the relay.
 */
export class OutboxRelay implements BackgroundPart {
  private timer?: NodeJS.Timeout;
  private running = false;
  private draining?: Promise<number>;
  private readonly options: RelayOptions;

  constructor(
    private readonly store: OutboxStore,
    private readonly delivery: OutboxDelivery,
    private readonly pubsub: PubSub,
    private readonly logger: Logger,
    options: Partial<RelayOptions> = {},
  ) {
    this.options = { ...DEFAULT_RELAY_OPTIONS, ...options };
  }

  register(wiring: Wiring): void {
    this.delivery.register?.(wiring);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.pubsub.subscribe(OUTBOX_NOTIFY_CHANNEL, () => this.kick());
    this.timer = setInterval(() => this.kick(), this.options.pollIntervalMs);
    this.timer.unref();
    this.kick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    await this.draining;
  }

  /** Hint that new events were committed. */
  notify(): void {
    this.pubsub.publish(OUTBOX_NOTIFY_CHANNEL, '1').catch(err => this.logger.warn({ err }, 'Outbox notify publish failed'));
    this.kick();
  }

  /** Processes every event that is due at `now`; returns how many events were attempted. */
  drain(now?: Date): Promise<number> {
    if (this.draining) return this.draining.then(() => this.drain(now));
    this.draining = this.drainLoop(now).finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }

  private kick(): void {
    if (!this.running || this.draining) return;
    this.drain().catch(err => this.logger.error({ err }, 'Outbox relay drain failed'));
  }

  private async drainLoop(fixedNow?: Date): Promise<number> {
    let processed = 0;
    const claimedThisRun = new Set<string>();
    for (;;) {
      const now = fixedNow ?? new Date();
      const record = await this.store.claimNext(now, this.options.leaseMs, [...claimedThisRun]);
      if (!record) return processed;
      claimedThisRun.add(record._id);
      processed++;
      await this.delivery.deliver(record, now);
    }
  }
}

/** Runs every pending handler inline; the outbox record itself carries retries and dead-lettering. */
export class DirectDelivery implements OutboxDelivery {
  private readonly options: RelayOptions;

  constructor(
    private readonly store: OutboxStore,
    private readonly bus: EventBus,
    private readonly logger: Logger,
    options: Partial<RelayOptions> = {},
  ) {
    this.options = { ...DEFAULT_RELAY_OPTIONS, ...options };
  }

  async deliver(record: OutboxRecord, now: Date): Promise<void> {
    const event = OutboxStore.toEvent(record);
    const ctx = { attempt: record.attempts, maxAttempts: this.options.maxAttempts };
    const errors: string[] = [];
    for (const sub of handlersOf(this.bus, record)) {
      if (record.handlersDone.includes(sub.id)) continue;
      try {
        await requestContext.run({ requestId: record.requestId ?? record._id }, () => sub.run(event, ctx));
        await this.store.markHandlerDone(record._id, sub.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`${sub.id}: ${message}`);
        this.logger.warn({ err, eventId: record._id, event: record.name, handler: sub.id, attempt: ctx.attempt }, 'Event handler failed');
      }
    }
    if (!errors.length) return this.store.complete(record._id, now);
    const error = errors.join('; ');
    if (record.attempts >= this.options.maxAttempts) {
      this.logger.error({ eventId: record._id, event: record.name, error }, 'Event moved to dead letter after max attempts');
      return this.store.deadLetter(record._id, error, now);
    }
    await this.store.reschedule(record._id, error, retryAt(record, now, this.options));
  }
}

interface OutboxHandlerJob {
  eventId: string;
  handlerId: string;
}

/**
 * Fans each event out to one queue job per handler, so handlers run on any worker and retry on
 * their own. Mongo stays the source of truth: a record is only marked `dispatched` after its jobs
 * are enqueued, and handler jobs re-check `handlersDone`, so a crash leads to redelivery, never loss.
 */
export class QueuedDelivery implements OutboxDelivery {
  private readonly options: RelayOptions;

  constructor(
    private readonly store: OutboxStore,
    private readonly bus: EventBus,
    private readonly queue: JobQueue,
    private readonly logger: Logger,
    options: Partial<RelayOptions> = {},
  ) {
    this.options = { ...DEFAULT_RELAY_OPTIONS, ...options };
  }

  register({ jobs }: Wiring): void {
    jobs.register<OutboxHandlerJob>({
      name: OUTBOX_HANDLER_JOB,
      queue: 'events',
      attempts: this.options.maxAttempts,
      backoffMs: this.options.baseBackoffMs,
      concurrency: 8,
      handler: (job, ctx) => this.handle(job, ctx),
    });
  }

  async deliver(record: OutboxRecord, now: Date): Promise<void> {
    const pending = handlersOf(this.bus, record).filter(s => !record.handlersDone.includes(s.id));
    if (!pending.length) return this.store.complete(record._id, now);
    try {
      await requestContext.run({ requestId: record.requestId ?? record._id }, async () => {
        for (const sub of pending) {
          await this.queue.enqueue<OutboxHandlerJob>(
            OUTBOX_HANDLER_JOB,
            { eventId: record._id, handlerId: sub.id },
            { jobId: `evt:${record._id}:${sub.id}` },
          );
        }
      });
      await this.store.markDispatched(record._id, now);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logger.warn({ err, eventId: record._id }, 'Could not enqueue event handlers; will retry');
      await this.store.reschedule(record._id, error, retryAt(record, now, this.options));
    }
  }

  /** Runs one handler for one event; the queue owns retries and dead-lettering. */
  private async handle({ eventId, handlerId }: OutboxHandlerJob, ctx: JobContext): Promise<void> {
    const record = await this.store.find(eventId);
    if (!record || record.handlersDone.includes(handlerId)) return;
    const handlers = handlersOf(this.bus, record);
    const subscription = handlers.find(s => s.id === handlerId);
    if (!subscription) {
      this.logger.warn({ eventId, handlerId, event: record.name }, 'No subscriber for dispatched event handler');
      return;
    }
    await subscription.run(OutboxStore.toEvent(record), { attempt: ctx.attempt, maxAttempts: ctx.maxAttempts });
    await this.store.markHandlerDone(eventId, handlerId);
    await this.store.completeIfAllHandled(
      eventId,
      handlers.map(s => s.id),
      new Date(),
    );
  }
}
