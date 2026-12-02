import type { Wiring } from '../../core/lifecycle';
import { moduleLogger } from '../../core/logger';
import { jobQueue, UnrecoverableJobError, type JobQueue } from '../../core/queue/job-queue';
import type { Channel, DeliveryReceipt, EmailProvider, SmsProvider } from './channels';
import * as notificationLog from './notification-log';
import { render, type RenderedMessage, type TemplateData, type TemplateName } from './templates';

/*
 * Customer notifications. Producers call `notify`, which only queues a job; the job calls `deliver`,
 * which renders the template and sends it on each channel at most once (the notification log is the
 * idempotency ledger). Recipients are never logged in full.
 */

const log = moduleLogger('notifications');

const SEND_NOTIFICATION_JOB = 'notifications.send';

export interface NotificationRequest<K extends TemplateName = TemplateName> {
  /** Stable idempotency key for the business fact, e.g. `order-shipped:<orderId>`. */
  key: string;
  template: K;
  data: TemplateData[K];
  to: { email?: string; phone?: string };
  channels?: Channel[];
}

type DeliveryOutcome = { channel: Channel; status: 'sent' | 'skipped' | 'unavailable' };

/** The providers and sender address deliveries go out through; set once at startup. */
export interface NotificationChannels {
  email: EmailProvider;
  sms?: SmsProvider;
  from: string;
}

interface Sender {
  recipient: (to: NotificationRequest['to']) => string | undefined;
  send: (to: string, message: RenderedMessage, idempotencyKey: string) => Promise<DeliveryReceipt>;
}

let current: NotificationChannels | undefined;

/** Stores the delivery channels once at startup, like `config()` and `outbox()`. */
export function setNotificationChannels(channels: NotificationChannels): void {
  current = channels;
}

/** The channels set at startup; tests read the console providers' `sent` messages through it. */
export function notificationChannels(): NotificationChannels {
  if (!current) throw new Error('Notification channels not set: call setNotificationChannels() at startup');
  return current;
}

function sendersFor({ email, sms, from }: NotificationChannels): Partial<Record<Channel, Sender>> {
  return {
    email: {
      recipient: to => to.email,
      send: (to, m, idempotencyKey) => email.send({ from, to, subject: m.subject, text: m.text, html: m.html, idempotencyKey }),
    },
    ...(sms && { sms: { recipient: to => to.phone, send: (to, m, idempotencyKey) => sms.send({ to, body: m.short, idempotencyKey }) } }),
  };
}

/** Consumer side: the job that sends queued notifications, retried with backoff. */
export function registerNotificationJobs({ jobs }: Wiring): void {
  jobs.register<NotificationRequest>({
    name: SEND_NOTIFICATION_JOB,
    queue: 'notifications',
    attempts: 6,
    backoffMs: 30_000,
    concurrency: 5,
    handler: async request => void (await deliver(request)),
  });
}

/** Producer side: notifications are always sent from the queue, never inline in a request or handler. */
export function notify<K extends TemplateName>(request: NotificationRequest<K>, jobs: JobQueue = jobQueue()): Promise<void> {
  log.debug({ key: request.key, template: request.template, channels: request.channels ?? ['email'] }, 'Notify: queueing the notification');
  return jobs.enqueue(SEND_NOTIFICATION_JOB, request, { jobId: `notify:${request.key}` });
}

/**
 * Sends on every requested channel at most once; throws so the job retries only the channels that failed.
 * `channels` is for tests; by default the ones set at startup are used.
 */
export async function deliver(
  request: NotificationRequest,
  channels: NotificationChannels = notificationChannels(),
): Promise<DeliveryOutcome[]> {
  log.debug({ key: request.key, template: request.template }, 'Deliver: rendering the template');
  const message = render(request.template, request.data);
  const senders = sendersFor(channels);
  const outcomes: DeliveryOutcome[] = [];
  const failures: string[] = [];
  let retryable = false;
  for (const channel of request.channels ?? ['email']) {
    const sender = senders[channel];
    const to = sender?.recipient(request.to);
    if (!sender || !to) {
      log.debug({ key: request.key, channel }, 'Deliver: no provider or no recipient for this channel, skipping it');
      outcomes.push({ channel, status: 'unavailable' });
      continue;
    }
    const id = `${request.key}:${channel}`;
    if (!(await notificationLog.claim({ _id: id, key: request.key, template: request.template, channel, to }))) {
      log.debug({ key: request.key, channel }, 'Deliver: already sent or being sent by another worker, skipping');
      outcomes.push({ channel, status: 'skipped' });
      continue;
    }
    try {
      log.debug({ key: request.key, channel }, 'Deliver: claimed, sending through the provider');
      const receipt = await sender.send(to, message, id);
      await notificationLog.markSent(id, receipt.provider, receipt.providerMessageId);
      log.debug({ key: request.key, channel, provider: receipt.provider }, 'Deliver: sent');
      outcomes.push({ channel, status: 'sent' });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await notificationLog.markFailed(id, error);
      log.warn({ err, key: request.key, channel }, 'Notification delivery failed');
      failures.push(`${channel}: ${error}`);
      if (!(err instanceof UnrecoverableJobError)) retryable = true;
    }
  }
  if (failures.length) {
    const summary = `Notification ${request.key} failed on ${failures.join('; ')}`;
    throw retryable ? new Error(summary) : new UnrecoverableJobError(summary);
  }
  return outcomes;
}
