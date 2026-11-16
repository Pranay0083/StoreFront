import type { Logger } from 'pino';
import type { EventBus } from '../../core/events/event-bus';
import type { JobQueue } from '../../core/queue/job-queue';
import type { OrdersService } from './orders.service';

export const EXPIRE_RESERVATION_JOB = 'orders.expire-reservation';
const SWEEP_RESERVATIONS_JOB = 'orders.sweep-reservations';

/** Fired a moment after the window closes so it never races a payment captured on the last second. */
const GRACE_MS = 1_000;

/**
 * Each unpaid order gets a delayed job that expires exactly its own reservation; a slow periodic
 * sweep remains as a safety net for jobs lost to a Redis flush or orders placed before deploy.
 */
export class ReservationExpiry {
  constructor(
    private readonly orders: OrdersService,
    private readonly jobs: JobQueue,
    private readonly logger: Logger,
    private readonly options: { sweepIntervalMs: number },
    private readonly clock: () => number = Date.now,
  ) {}

  register(bus: EventBus): void {
    this.jobs.register<{ orderId: string }>({
      name: EXPIRE_RESERVATION_JOB,
      queue: 'maintenance',
      attempts: 5,
      backoffMs: 5_000,
      handler: ({ orderId }) => this.expire(orderId),
    });
    this.jobs.register({
      name: SWEEP_RESERVATIONS_JOB,
      queue: 'maintenance',
      attempts: 1,
      handler: () => this.sweep().then(() => undefined),
    });
    bus.subscribe('OrderPlaced', 'orders.schedule-reservation-expiry', event => this.expire(event.payload.orderId));
  }

  start(): void {
    this.jobs
      .schedule(SWEEP_RESERVATIONS_JOB, {}, { everyMs: this.options.sweepIntervalMs })
      .catch(err => this.logger.error({ err }, 'Could not schedule the reservation sweep'));
  }

  sweep(now = new Date()): Promise<number> {
    return this.orders.sweepExpiredReservations(now);
  }

  /** Expires the order's reservation if its window has closed, otherwise schedules itself for when it does. */
  async expire(orderId: string): Promise<void> {
    const reservedUntil = await this.orders.reservedUntil(orderId);
    if (!reservedUntil) return;
    const remaining = reservedUntil.getTime() - this.clock();
    if (remaining <= 0) {
      await this.orders.expireReservation(orderId);
      return;
    }
    const delayMs = remaining + GRACE_MS;
    await this.jobs.enqueue(EXPIRE_RESERVATION_JOB, { orderId }, { jobId: `expire:${orderId}:${Math.ceil(delayMs / 1000)}`, delayMs });
  }
}
