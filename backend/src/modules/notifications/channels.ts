import { moduleLogger } from '../../core/logger';
import { maskRecipient } from '../../core/text';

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

/** A provider that logs instead of sending and keeps the last messages, for inspection and tests. */
export interface ConsoleProvider<M> extends Provider<M> {
  readonly sent: M[];
}

/**
 * Logs instead of sending and keeps the last messages for inspection. The default e-mail provider
 * in development, and the only SMS provider: no SMS gateway is integrated yet, so SMS are logged.
 */
export function consoleProvider<M extends { to: string; subject?: string }>(channel: Channel): ConsoleProvider<M> {
  const log = moduleLogger(`notifications.console.${channel}`);
  const sent: M[] = [];
  return {
    name: 'console',
    sent,
    async send(message) {
      sent.push(message);
      if (sent.length > KEEP_SENT) sent.shift();
      log.info(
        { to: maskRecipient(message.to), channel, ...(message.subject && { subject: message.subject }) },
        'Notification (console provider)',
      );
      return { provider: 'console' };
    },
  };
}
