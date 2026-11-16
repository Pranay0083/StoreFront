import type { Logger } from 'pino';
import type { DomainEventName } from '../events/domain-events';
import type { EventBus } from '../events/event-bus';
import type { OutboxRecord } from '../events/outbox.model';
import { OutboxStore } from '../events/outbox.store';
import type { Wiring } from '../lifecycle';
import type { JobContext, JobQueue } from '../queue/job-queue';
import { requestContext } from '../request-context';
import { backoffDelay } from '../resilience/retry';
import type { OutboxDelivery } from './relay';

/** How often an event's handlers are retried before it is dead-lettered. */
export interface DeliveryOptions {
  maxAttempts: number;
  baseBackoffMs: number;
}

const DEFAULT_DELIVERY_OPTIONS: DeliveryOptions = { maxAttempts: 8, baseBackoffMs: 2_000 };

export const OUTBOX_HANDLER_JOB = 'outbox.handle-event';

const retryAt = (record: OutboxRecord, now: Date, options: DeliveryOptions) =>
  new Date(now.getTime() + backoffDelay(record.attempts, { baseDelayMs: options.baseBackoffMs, maxDelayMs: Infinity, jitter: 'none' }));

const handlersOf = (bus: EventBus, record: OutboxRecord) => bus.handlersFor(record.name as DomainEventName);

/** Runs every pending handler inline; the outbox record itself carries retries and dead-lettering. */
export class DirectDelivery implements OutboxDelivery {
  private readonly options: DeliveryOptions;

  constructor(
    private readonly store: OutboxStore,
    private readonly bus: EventBus,
    private readonly logger: Logger,
    options: Partial<DeliveryOptions> = {},
  ) {
    this.options = { ...DEFAULT_DELIVERY_OPTIONS, ...options };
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
  private readonly options: DeliveryOptions;

  constructor(
    private readonly store: OutboxStore,
    private readonly bus: EventBus,
    private readonly queue: JobQueue,
    private readonly logger: Logger,
    options: Partial<DeliveryOptions> = {},
  ) {
    this.options = { ...DEFAULT_DELIVERY_OPTIONS, ...options };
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
