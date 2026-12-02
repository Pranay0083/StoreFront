import nodemailer, { type Transporter } from 'nodemailer';
import { config, type Env } from '../../core/config/env';
import { moduleLogger } from '../../core/logger';
import { UnrecoverableJobError } from '../../core/queue/job-queue';
import { maskEmail } from '../../core/text';
import { consoleProvider, type EmailMessage, type EmailProvider } from './channels';

const log = moduleLogger('notifications.providers');

/** SMTP via nodemailer. 5xx replies are permanent rejections (bad mailbox, policy) and are not retried. */
export function smtpEmailProvider(urlOrTransport: string | Transporter): EmailProvider {
  const transport = typeof urlOrTransport === 'string' ? nodemailer.createTransport(urlOrTransport) : urlOrTransport;
  return {
    name: 'smtp',
    async send(message) {
      log.debug({ to: maskEmail(message.to), key: message.idempotencyKey }, 'SMTP: sending the e-mail');
      try {
        const info = await transport.sendMail({
          from: message.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: message.html,
          headers: { 'X-Entity-Ref-ID': message.idempotencyKey },
        });
        log.debug({ key: message.idempotencyKey, providerMessageId: info.messageId }, 'SMTP: accepted');
        return { provider: 'smtp', providerMessageId: info.messageId };
      } catch (err) {
        const code = (err as { responseCode?: number }).responseCode;
        log.debug({ key: message.idempotencyKey, responseCode: code ?? null }, 'SMTP: failed');
        if (code && code >= 500 && code < 600) throw new UnrecoverableJobError(`SMTP rejected the message (${code})`);
        throw err;
      }
    },
  };
}

type FetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

/** Resend HTTP API. Its Idempotency-Key header makes retried sends safe at the provider too. */
export function resendEmailProvider(
  apiKey: string,
  fetchFn: FetchFn = (url, init) => fetch(url, init),
  endpoint = 'https://api.resend.com/emails',
): EmailProvider {
  return {
    name: 'resend',
    async send(message: EmailMessage) {
      log.debug({ to: maskEmail(message.to), key: message.idempotencyKey }, 'Resend: sending the e-mail');
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': message.idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify({ from: message.from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
      });
      if (res.ok) {
        const body = (await res.json()) as { id?: string };
        log.debug({ key: message.idempotencyKey, providerMessageId: body.id ?? null }, 'Resend: accepted');
        return { provider: 'resend', ...(body.id && { providerMessageId: body.id }) };
      }
      const detail = (await res.text()).slice(0, 300);
      log.debug({ key: message.idempotencyKey, status: res.status }, 'Resend: refused');
      // 4xx means Resend rejected this message for good, except 429 (its rate limit), which a retry can get past.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        throw new UnrecoverableJobError(`Resend rejected the message (${res.status}): ${detail}`);
      }
      throw Object.assign(new Error(`Resend request failed (${res.status}): ${detail}`), { status: res.status });
    },
  };
}

/** Resend when its API key is set, else SMTP when a URL is set, else the console (development). */
export function createEmailProvider(settings: Pick<Env, 'RESEND_API_KEY' | 'SMTP_URL'> = config()): EmailProvider {
  const provider = settings.RESEND_API_KEY
    ? resendEmailProvider(settings.RESEND_API_KEY)
    : settings.SMTP_URL
      ? smtpEmailProvider(settings.SMTP_URL)
      : consoleProvider<EmailMessage>('email');
  log.debug({ provider: provider.name }, 'E-mail: provider chosen from the configuration');
  return provider;
}
