import type { Logger } from 'pino';
import type { Wiring } from '../../core/lifecycle';
import { UnrecoverableJobError, type JobQueue } from '../../core/queue/job-queue';
import type { Channel, DeliveryReceipt, EmailProvider, SmsProvider } from './channels';
import type * as notificationLog from './notification-log';
import { render, type RenderedMessage, type TemplateData, type TemplateName } from './templates';

// Transitional: this class still receives the notification log (now a function module) through its constructor.
type NotificationLogRepository = typeof notificationLog;

const SEND_NOTIFICATION_JOB = 'notifications.send';

interface NotificationRequest<K extends TemplateName = TemplateName> {
  /** Stable idempotency key for the business fact, e.g. `order-shipped:<orderId>`. */
  key: string;
  template: K;
  data: TemplateData[K];
  to: { email?: string; phone?: string };
  channels?: Channel[];
}

type DeliveryOutcome = { channel: Channel; status: 'sent' | 'skipped' | 'unavailable' };

interface Sender {
  recipient: (to: NotificationRequest['to']) => string | undefined;
  send: (to: string, message: RenderedMessage, idempotencyKey: string) => Promise<DeliveryReceipt>;
}

export class NotificationService {
  private readonly senders: Partial<Record<Channel, Sender>>;

  constructor(
    email: EmailProvider,
    sms: SmsProvider | undefined,
    private readonly log: NotificationLogRepository,
    from: string,
    private readonly logger: Logger,
  ) {
    this.senders = {
      email: {
        recipient: to => to.email,
        send: (to, m, idempotencyKey) => email.send({ from, to, subject: m.subject, text: m.text, html: m.html, idempotencyKey }),
      },
      ...(sms && { sms: { recipient: to => to.phone, send: (to, m, idempotencyKey) => sms.send({ to, body: m.short, idempotencyKey }) } }),
    };
  }

  /** Sends on every requested channel at most once; throws so the job retries only the channels that failed. */
  async deliver(request: NotificationRequest): Promise<DeliveryOutcome[]> {
    const message = render(request.template, request.data);
    const outcomes: DeliveryOutcome[] = [];
    const failures: string[] = [];
    let retryable = false;
    for (const channel of request.channels ?? ['email']) {
      const sender = this.senders[channel];
      const to = sender?.recipient(request.to);
      if (!sender || !to) {
        outcomes.push({ channel, status: 'unavailable' });
        continue;
      }
      const id = `${request.key}:${channel}`;
      if (!(await this.log.claim({ _id: id, key: request.key, template: request.template, channel, to }))) {
        outcomes.push({ channel, status: 'skipped' });
        continue;
      }
      try {
        const receipt = await sender.send(to, message, id);
        await this.log.markSent(id, receipt.provider, receipt.providerMessageId);
        outcomes.push({ channel, status: 'sent' });
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        await this.log.markFailed(id, error);
        this.logger.warn({ err, key: request.key, channel }, 'Notification delivery failed');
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
}

/** Producer side: notifications are always sent from the queue, never inline in a request or handler. */
export class NotificationDispatcher {
  constructor(
    private readonly jobs: JobQueue,
    private readonly service: NotificationService,
  ) {}

  register({ jobs }: Wiring): void {
    jobs.register<NotificationRequest>({
      name: SEND_NOTIFICATION_JOB,
      queue: 'notifications',
      attempts: 6,
      backoffMs: 30_000,
      concurrency: 5,
      handler: async request => void (await this.service.deliver(request)),
    });
  }

  notify<K extends TemplateName>(request: NotificationRequest<K>): Promise<void> {
    return this.jobs.enqueue(SEND_NOTIFICATION_JOB, request, { jobId: `notify:${request.key}` });
  }
}
