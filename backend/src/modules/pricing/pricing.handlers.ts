import type { EventBus } from '../../core/events/event-bus';
import { moduleLogger } from '../../core/logger';
import { inTransaction } from '../../core/persistence/transaction';
import * as pricing from './pricing.service';

const log = moduleLogger('pricing.events');

/** Promotion uses go back when an order is cancelled before payment or refunded in full; partial refunds keep them. */
export function registerPricingHandlers(bus: EventBus): void {
  bus.subscribe('OrderCancelled', 'pricing.release-redemption', async event => {
    log.debug({ eventId: event.id, orderId: event.payload.orderId }, 'OrderCancelled: giving the order’s promotion uses back');
    await inTransaction(session => pricing.release(event.payload.orderId, session));
  });
  bus.subscribe('RefundCompleted', 'pricing.release-on-full-refund', async event => {
    if (!event.payload.fullyRefunded) {
      log.debug({ eventId: event.id, orderId: event.payload.orderId }, 'RefundCompleted: partial refund, the promotion uses stay counted');
      return;
    }
    log.debug(
      { eventId: event.id, orderId: event.payload.orderId },
      'RefundCompleted: full refund, giving the order’s promotion uses back',
    );
    await inTransaction(session => pricing.release(event.payload.orderId, session));
  });
}
