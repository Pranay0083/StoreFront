import type { Logger } from 'pino';

export type Channel = 'email' | 'sms';

export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Forwarded to providers that deduplicate, so a retried job never sends twice upstream. */
  idempotencyKey: string;
}

export interface ShortMessage {
  to: string;
  body: string;
  idempotencyKey: string;
}

export interface DeliveryReceipt {
  provider: string;
  providerMessageId?: string;
}

export interface Provider<M> {
  readonly name: string;
  send(message: M): Promise<DeliveryReceipt>;
}

export type EmailProvider = Provider<EmailMessage>;
export type SmsProvider = Provider<ShortMessage>;

const KEEP_SENT = 50;

/**
 * Logs instead of sending and keeps the last messages for inspection. The default e-mail provider
 * in development, and the only SMS provider: no SMS gateway is integrated yet, so SMS are logged.
 */
export class ConsoleProvider<M extends { to: string }> implements Provider<M> {
  readonly name = 'console';
  readonly sent: M[] = [];

  constructor(
    private readonly channel: Channel,
    private readonly logger: Logger,
  ) {}

  async send(message: M): Promise<DeliveryReceipt> {
    this.sent.push(message);
    if (this.sent.length > KEEP_SENT) this.sent.shift();
    this.logger.info({ to: message.to, channel: this.channel }, 'Notification (console provider)');
    return { provider: this.name };
  }
}
