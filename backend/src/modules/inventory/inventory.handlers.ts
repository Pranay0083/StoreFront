import { isLowStock, LOW_STOCK_THRESHOLD, stockOf } from '@storefront/contracts';
import { domainEvent } from '../../core/events/domain-events';
import type { EventBus } from '../../core/events/event-bus';
import { outbox } from '../../core/events/outbox.store';
import { moduleLogger } from '../../core/logger';
import * as stock from './stock.repository';

const log = moduleLogger('inventory.events');

export function registerInventoryHandlers(bus: EventBus): void {
  bus.subscribe('OrderPaid', 'inventory.detect-low-stock', async event => {
    log.debug(
      { eventId: event.id, orderId: event.aggregateId, lines: event.payload.items.length },
      'OrderPaid: checking the sold variants for low stock',
    );
    const low = [];
    for (const line of event.payload.items) {
      const left = stockOf(await stock.findStockLevels(line.productId), line.size);
      if (left !== undefined && isLowStock(left)) {
        // Deterministic id: a retried delivery re-publishes the same fact instead of a duplicate alert.
        low.push(
          domainEvent(
            'StockLow',
            line.productId,
            { productId: line.productId, size: line.size, stock: left, threshold: LOW_STOCK_THRESHOLD },
            `stock-low:${event.id}:${line.productId}:${line.size}`,
          ),
        );
      }
    }
    log.debug({ eventId: event.id, lowVariants: low.length }, 'OrderPaid: queueing StockLow for the variants below the threshold');
    await outbox().append(low);
  });

  bus.subscribe('StockLow', 'inventory.alert-low-stock', async event => {
    log.warn(event.payload, 'Stock below threshold');
  });
}
