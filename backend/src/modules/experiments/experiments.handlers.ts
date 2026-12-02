import type { EventBus } from '../../core/events/event-bus';
import { moduleLogger } from '../../core/logger';
import * as experiments from './experiments.service';

const log = moduleLogger('experiments.events');

export function registerExperimentHandlers(bus: EventBus): void {
  bus.subscribe('OrderPaid', 'experiments.attribute-conversion', async event => {
    log.debug({ eventId: event.id, orderId: event.payload.orderId }, 'OrderPaid: attributing the conversion to experiments');
    await experiments.recordConversion(
      { orderId: event.payload.orderId, userId: event.payload.userId, total: event.payload.total },
      new Date(event.occurredAt),
    );
  });
}
