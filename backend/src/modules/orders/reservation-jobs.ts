import { config } from '../../core/config/env';
import type { BackgroundPart, Wiring } from '../../core/lifecycle';
import { moduleLogger } from '../../core/logger';
import { jobQueue, type JobQueue } from '../../core/queue/job-queue';
import * as orders from './orders.service';

/*
 * Each unpaid order gets a delayed job that expires exactly its own reservation; a slow periodic
 * sweep remains as a safety net for jobs lost to a Redis flush or orders placed before deploy.
 */

const log = moduleLogger('orders.expiry');

export const EXPIRE_RESERVATION_JOB = 'orders.expire-reservation';
const SWEEP_RESERVATIONS_JOB = 'orders.sweep-reservations';

/** Fired a moment after the window closes so it never races a payment captured on the last second. */
const GRACE_MS = 1_000;

/** Where a follow-up expiry job goes and what time it is; tests pass their own queue and clock. */
export interface ExpiryContext {
  jobs: JobQueue;
  clock: () => number;
}

const current = (): ExpiryContext => ({ jobs: jobQueue(), clock: Date.now });

/** Defines both jobs on this queue and schedules an expiry for every placed order (every process). */
export function registerReservationJobs({ bus, jobs }: Wiring, clock: () => number = Date.now): void {
  const context = { jobs, clock };
  jobs.register<{ orderId: string }>({
    name: EXPIRE_RESERVATION_JOB,
    queue: 'maintenance',
    attempts: 5,
    backoffMs: 5_000,
    handler: ({ orderId }) => expire(orderId, context),
  });
  jobs.register({
    name: SWEEP_RESERVATIONS_JOB,
    queue: 'maintenance',
    attempts: 1,
    handler: () => sweep().then(() => undefined),
  });
  bus.subscribe('OrderPlaced', 'orders.schedule-reservation-expiry', event => expire(event.payload.orderId, context));
}

/** Arms the periodic safety-net sweep (only where jobs are consumed). */
function start(): void {
  const everyMs = config().RESERVATION_SWEEP_INTERVAL_MS;
  log.debug({ everyMs }, 'Schedule: arming the periodic reservation sweep');
  jobQueue()
    .schedule(SWEEP_RESERVATIONS_JOB, {}, { everyMs })
    .catch(err => log.error({ err }, 'Could not schedule the reservation sweep'));
}

export const reservationExpiry: BackgroundPart = { register: wiring => registerReservationJobs(wiring), start };

export function sweep(now = new Date()): Promise<number> {
  return orders.sweepExpiredReservations(now);
}

/** Expires the order's reservation if its window has closed, otherwise schedules itself for when it does. */
export async function expire(orderId: string, { jobs, clock }: ExpiryContext = current()): Promise<void> {
  const reservedUntil = await orders.reservedUntil(orderId);
  if (!reservedUntil) {
    log.debug({ orderId }, 'Expiry: nothing to do, the order is paid, cancelled or gone');
    return;
  }
  const remaining = reservedUntil.getTime() - clock();
  if (remaining <= 0) {
    log.debug({ orderId }, 'Expiry: the payment window has closed, expiring now');
    await orders.expireReservation(orderId);
    return;
  }
  const delayMs = remaining + GRACE_MS;
  log.debug({ orderId, delayMs }, 'Expiry: the window is still open, scheduling a check for when it closes');
  await jobs.enqueue(EXPIRE_RESERVATION_JOB, { orderId }, { jobId: `expire:${orderId}:${Math.ceil(delayMs / 1000)}`, delayMs });
}
