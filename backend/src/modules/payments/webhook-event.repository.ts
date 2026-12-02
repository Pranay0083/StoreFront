import { moduleLogger } from '../../core/logger';
import { isDuplicateKeyError } from '../../core/persistence/mongo-errors';
import { WebhookEventModel } from './webhook-event.model';

const log = moduleLogger('payments.webhooks.db');

/** Returns false when the event was already recorded (unique index on eventId). */
export async function recordOnce(eventId: string, event?: string): Promise<boolean> {
  log.debug({ eventId, event }, 'DB webhookevents.create: recording the event id (the unique index rejects a repeat)');
  try {
    await WebhookEventModel.create({ eventId, event });
    log.debug({ eventId }, 'DB webhookevents.create: done, first delivery');
    return true;
  } catch (e) {
    if (!isDuplicateKeyError(e)) throw e;
    log.debug({ eventId }, 'DB webhookevents.create: duplicate key, this event was already received');
    return false;
  }
}

export async function forget(eventId: string): Promise<void> {
  log.debug({ eventId }, 'DB webhookevents.deleteOne: forgetting the event so the provider’s retry is processed');
  await WebhookEventModel.deleteOne({ eventId });
}
