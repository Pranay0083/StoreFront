import { isDuplicateKeyError } from '../../core/persistence/mongo-errors';
import { WebhookEventModel } from './webhook-event.model';

export class WebhookEventRepository {
  /** Returns false when the event was already recorded (unique index on eventId). */
  async recordOnce(eventId: string, event?: string): Promise<boolean> {
    try {
      await WebhookEventModel.create({ eventId, event });
      return true;
    } catch (e) {
      if (isDuplicateKeyError(e)) return false;
      throw e;
    }
  }

  async forget(eventId: string): Promise<void> {
    await WebhookEventModel.deleteOne({ eventId });
  }
}
