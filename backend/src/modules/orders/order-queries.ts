import { REVENUE_STATUSES, type OrderStatus } from '@storefront/contracts';
import { isValidObjectId } from 'mongoose';
import { OrderModel } from './order.model';

/** Orders the customer went through with: paid for, whether or not they were refunded later. */
const COMPLETED_STATUSES: readonly OrderStatus[] = [...REVENUE_STATUSES, 'refunded'];

/** The goods reached the customer and are still theirs. */
const RECEIVED_STATUSES: readonly OrderStatus[] = ['delivered'];

/** What other modules may ask about a customer's orders; they never read the orders collection themselves. */
export class OrderQueries {
  async hasReceived(userId: string, productId: string): Promise<boolean> {
    return (await OrderModel.exists({ userId, status: { $in: RECEIVED_STATUSES }, 'items.productId': productId })) !== null;
  }

  completedOrderCount(userId: string): Promise<number> {
    if (!isValidObjectId(userId)) return Promise.resolve(0);
    return OrderModel.countDocuments({ userId, status: { $in: COMPLETED_STATUSES } });
  }
}
