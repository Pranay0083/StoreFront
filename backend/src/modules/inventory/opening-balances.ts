import { lineKey, systemActor } from '@storefront/contracts';
import type { mongo } from 'mongoose';
import { ProductModel } from '../catalog/product.model';
import { InventoryMovementModel } from './inventory-movement.model';
import type { NewMovement } from './inventory.repository';

/** The ledger entry that explains stock which existed before the ledger saw it. */
export const openingBalance = (productId: string, size: string, delta: number, actor: string): NewMovement => ({
  productId,
  size,
  type: 'ADJUST',
  qty: Math.abs(delta),
  delta,
  actor,
  note: 'Opening balance',
});

/**
 * Brings the ledger in line with the stock counters by appending one opening balance per variant whose
 * counter is not explained by existing movements. Idempotent. Pass `productIds` to limit it to those
 * products: on a live store the store-wide run would also "explain away" genuine drift that reconcile
 * must keep showing.
 */
export async function recordOpeningBalances(
  db: mongo.Db,
  options: { actor?: string; productIds?: readonly mongo.ObjectId[] } = {},
): Promise<number> {
  const actor = options.actor ?? systemActor('opening-balance');
  const scope = options.productIds ? { productId: { $in: [...options.productIds] } } : {};
  const movements = db.collection(InventoryMovementModel.collection.collectionName);
  const balances = await movements
    .aggregate<{ _id: { productId: mongo.ObjectId; size: string }; balance: number }>([
      { $match: scope },
      { $group: { _id: { productId: '$productId', size: '$size' }, balance: { $sum: '$delta' } } },
    ])
    .toArray();
  const ledger = new Map(balances.map(b => [lineKey({ productId: String(b._id.productId), size: b._id.size }), b.balance]));

  const createdAt = new Date();
  const opening = [];
  const products = db.collection<{ _id: mongo.ObjectId; sizes?: Array<{ size: string; stock: number }> }>(
    ProductModel.collection.collectionName,
  );
  const filter = options.productIds ? { _id: { $in: [...options.productIds] } } : {};
  for await (const product of products.find(filter, { projection: { sizes: 1 } })) {
    for (const variant of product.sizes ?? []) {
      const delta = variant.stock - (ledger.get(lineKey({ productId: String(product._id), size: variant.size })) ?? 0);
      if (delta !== 0)
        opening.push({ ...openingBalance(String(product._id), variant.size, delta, actor), productId: product._id, createdAt });
    }
  }
  if (opening.length) await movements.insertMany(opening);
  return opening.length;
}
