import mongoose, { Schema } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import { isDuplicateKeyError } from '../../core/persistence/mongo-errors';
import type { Channel } from './channels';

const NOTIFICATION_STATUSES = ['sending', 'sent', 'failed'] as const;
type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

interface NotificationLogRecord {
  /** `<idempotency key>:<channel>` */
  _id: string;
  key: string;
  template: string;
  channel: Channel;
  to: string;
  status: NotificationStatus;
  attempts: number;
  provider?: string;
  providerMessageId?: string;
  lastError?: string;
  lockedAt: Date;
  sentAt?: Date;
  createdAt: Date;
}

const schema = new Schema<NotificationLogRecord>(
  {
    _id: { type: String, required: true },
    key: { type: String, required: true },
    template: { type: String, required: true },
    channel: { type: String, required: true },
    to: { type: String, required: true },
    status: { type: String, enum: NOTIFICATION_STATUSES, required: true },
    attempts: { type: Number, default: 0 },
    provider: String,
    providerMessageId: String,
    lastError: String,
    lockedAt: { type: Date, required: true },
    sentAt: Date,
    createdAt: { type: Date, required: true },
  },
  { versionKey: false },
);

schema.index({ key: 1 });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 3600 });

export const NotificationLogModel = mongoose.model<NotificationLogRecord>('NotificationLog', schema, 'notification_log');

/** A claim older than this belongs to a worker that died mid-send. */
const STALE_LOCK_MS = 2 * 60_000;

const log = moduleLogger('notifications.log');

/*
 * Idempotency ledger: one row per (key, channel). A row that reached `sent` is never sent again.
 */

/** Claims the right to send; false when it was already sent or another worker is sending it right now. */
export async function claim(
  entry: Pick<NotificationLogRecord, '_id' | 'key' | 'template' | 'channel' | 'to'>,
  now = new Date(),
): Promise<boolean> {
  log.debug({ id: entry._id, template: entry.template }, 'DB notification_log.create: claiming the first send');
  try {
    await NotificationLogModel.create({ ...entry, status: 'sending', attempts: 1, lockedAt: now, createdAt: now });
    log.debug({ id: entry._id }, 'DB notification_log.create: claimed');
    return true;
  } catch (e) {
    if (!isDuplicateKeyError(e)) throw e;
  }
  log.debug({ id: entry._id }, 'DB notification_log.findOneAndUpdate: already logged, reclaiming only if it failed or its sender died');
  const taken = await NotificationLogModel.findOneAndUpdate(
    {
      _id: entry._id,
      $or: [{ status: 'failed' }, { status: 'sending', lockedAt: { $lt: new Date(now.getTime() - STALE_LOCK_MS) } }],
    },
    { $set: { status: 'sending', lockedAt: now }, $inc: { attempts: 1 } },
  ).lean();
  log.debug({ id: entry._id, claimed: taken !== null }, 'DB notification_log.findOneAndUpdate: done');
  return taken !== null;
}

export async function markSent(id: string, provider: string, providerMessageId?: string): Promise<void> {
  log.debug({ id, provider }, 'DB notification_log.updateOne: marking it sent');
  await NotificationLogModel.updateOne(
    { _id: id },
    { $set: { status: 'sent', sentAt: new Date(), provider, ...(providerMessageId && { providerMessageId }) }, $unset: { lastError: 1 } },
  );
}

export async function markFailed(id: string, error: string): Promise<void> {
  log.debug({ id }, 'DB notification_log.updateOne: marking it failed');
  await NotificationLogModel.updateOne({ _id: id }, { $set: { status: 'failed', lastError: error.slice(0, 500) } });
}
