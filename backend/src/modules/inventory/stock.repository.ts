import { isObjectId, type LowStockRow } from '@storefront/contracts';
import mongoose, { type mongo } from 'mongoose';
import { moduleLogger } from '../../core/logger';
import type { Session } from '../../core/persistence/transaction';

/**
 * Stock counters live on the catalog's product documents (`sizes[].stock`) so listings read them with
 * the product; only inventory writes them, always together with a ledger movement.
 */
export const PRODUCTS_COLLECTION = 'products';

const log = moduleLogger('inventory.stock');

interface StockLevels {
  _id: mongo.ObjectId;
  title: string;
  sizes: Array<{ size: string; stock: number }>;
}

const products = () => mongoose.connection.collection<StockLevels & { slug: string; images?: string[] }>(PRODUCTS_COLLECTION);
/** Unknown ids match nothing, like any other product that does not exist. */
const byId = (id: string) => ({ _id: { $in: isObjectId(id) ? [new mongoose.Types.ObjectId(id)] : [] } });
/** Kept in step with the product schema's timestamps, which raw driver writes do not maintain. */
const touched = () => ({ $set: { updatedAt: new Date() } });

export async function findStockLevels(productId: string, session?: Session): Promise<StockLevels | null> {
  log.debug({ productId, inTransaction: !!session }, 'DB products.findOne: loading stock levels');
  const product = await products().findOne<StockLevels>(byId(productId), { projection: { title: 1, sizes: 1 }, session });
  log.debug({ productId, found: !!product, sizes: product?.sizes.map(s => `${s.size}:${s.stock}`) }, 'DB products.findOne: done');
  return product;
}

export async function allStockLevels(): Promise<StockLevels[]> {
  log.debug('DB products.find: loading stock levels of every product');
  const all = await products()
    .find<StockLevels>({}, { projection: { title: 1, sizes: 1 } })
    .toArray();
  log.debug({ products: all.length }, 'DB products.find: done');
  return all;
}

/** Atomically takes `qty` units only if at least that many are in stock; returns false otherwise. */
export async function tryDecrement(productId: string, size: string, qty: number, session: Session): Promise<boolean> {
  log.debug({ productId, size, qty }, 'DB products.updateOne: taking stock if at least qty units are left');
  const res = await products().updateOne(
    { ...byId(productId), sizes: { $elemMatch: { size, stock: { $gte: qty } } } },
    { $inc: { 'sizes.$.stock': -qty }, ...touched() },
    { session },
  );
  log.debug({ productId, size, qty, taken: res.modifiedCount === 1 }, 'DB products.updateOne: done');
  return res.modifiedCount === 1;
}

/** Returns false when the product or size no longer exists. */
export async function increment(productId: string, size: string, qty: number, session: Session): Promise<boolean> {
  log.debug({ productId, size, qty }, 'DB products.updateOne: putting units back into stock');
  const res = await products().updateOne(
    { ...byId(productId), 'sizes.size': size },
    { $inc: { 'sizes.$.stock': qty }, ...touched() },
    { session },
  );
  log.debug({ productId, size, qty, variantExists: res.matchedCount === 1 }, 'DB products.updateOne: done');
  return res.matchedCount === 1;
}

export async function lowStock(threshold: number, limit = 12): Promise<LowStockRow[]> {
  log.debug({ threshold, limit }, 'DB products.aggregate: finding variants below the low-stock threshold');
  const rows = await products()
    .aggregate<LowStockRow>([
      { $unwind: '$sizes' },
      { $match: { 'sizes.stock': { $lt: threshold } } },
      { $project: { title: 1, slug: 1, image: { $arrayElemAt: ['$images', 0] }, size: '$sizes.size', stock: '$sizes.stock' } },
      { $sort: { stock: 1 } },
      { $limit: limit },
    ])
    .toArray();
  log.debug({ count: rows.length }, 'DB products.aggregate: done');
  return rows;
}

/** The stock reads other modules depend on. */
export interface StockReader {
  lowStock(threshold: number, limit?: number): Promise<LowStockRow[]>;
}
