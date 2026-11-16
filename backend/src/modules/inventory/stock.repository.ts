import { isObjectId } from '@storefront/contracts';
import mongoose, { type mongo } from 'mongoose';
import type { Session } from '../../core/persistence/transaction';

/**
 * Stock counters live on the catalog's product documents (`sizes[].stock`) so listings read them with
 * the product; only inventory writes them, always together with a ledger movement.
 */
export const PRODUCTS_COLLECTION = 'products';

export interface StockLevels {
  _id: mongo.ObjectId;
  title: string;
  sizes: Array<{ size: string; stock: number }>;
}

export interface LowStockRow {
  _id: string;
  title: string;
  slug: string;
  image?: string;
  size: string;
  stock: number;
}

const products = () => mongoose.connection.collection<StockLevels & { slug: string; images?: string[] }>(PRODUCTS_COLLECTION);
/** Unknown ids match nothing, like any other product that does not exist. */
const byId = (id: string) => ({ _id: { $in: isObjectId(id) ? [new mongoose.Types.ObjectId(id)] : [] } });
/** Kept in step with the product schema's timestamps, which raw driver writes do not maintain. */
const touched = () => ({ $set: { updatedAt: new Date() } });

export class StockRepository {
  findStockLevels(productId: string, session?: Session): Promise<StockLevels | null> {
    return products().findOne<StockLevels>(byId(productId), { projection: { title: 1, sizes: 1 }, session });
  }

  allStockLevels(): Promise<StockLevels[]> {
    return products()
      .find<StockLevels>({}, { projection: { title: 1, sizes: 1 } })
      .toArray();
  }

  /** Atomically takes `qty` units only if at least that many are in stock; returns false otherwise. */
  async tryDecrement(productId: string, size: string, qty: number, session: Session): Promise<boolean> {
    const res = await products().updateOne(
      { ...byId(productId), sizes: { $elemMatch: { size, stock: { $gte: qty } } } },
      { $inc: { 'sizes.$.stock': -qty }, ...touched() },
      { session },
    );
    return res.modifiedCount === 1;
  }

  /** Returns false when the product or size no longer exists. */
  async increment(productId: string, size: string, qty: number, session: Session): Promise<boolean> {
    const res = await products().updateOne(
      { ...byId(productId), 'sizes.size': size },
      { $inc: { 'sizes.$.stock': qty }, ...touched() },
      { session },
    );
    return res.matchedCount === 1;
  }

  lowStock(threshold: number, limit = 12): Promise<LowStockRow[]> {
    return products()
      .aggregate<LowStockRow>([
        { $unwind: '$sizes' },
        { $match: { 'sizes.stock': { $lt: threshold } } },
        { $project: { title: 1, slug: 1, image: { $arrayElemAt: ['$images', 0] }, size: '$sizes.size', stock: '$sizes.stock' } },
        { $sort: { stock: 1 } },
        { $limit: limit },
      ])
      .toArray();
  }
}
