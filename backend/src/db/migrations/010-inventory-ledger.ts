import type { mongo } from 'mongoose';
import type { Migration } from '../migration';

/** Appends one opening balance per variant whose stock counter the (empty or partial) ledger does not explain. */
async function recordOpeningBalances(db: mongo.Db): Promise<void> {
  const movements = db.collection('inventorymovements');
  const balances = await movements
    .aggregate<{ _id: { productId: mongo.ObjectId; size: string }; balance: number }>([
      { $group: { _id: { productId: '$productId', size: '$size' }, balance: { $sum: '$delta' } } },
    ])
    .toArray();
  const ledger = new Map(balances.map(b => [`${String(b._id.productId)}::${b._id.size}`, b.balance]));

  const createdAt = new Date();
  const opening = [];
  const products = db.collection<{ _id: mongo.ObjectId; sizes?: Array<{ size: string; stock: number }> }>('products');
  for await (const product of products.find({}, { projection: { sizes: 1 } })) {
    for (const variant of product.sizes ?? []) {
      const delta = variant.stock - (ledger.get(`${String(product._id)}::${variant.size}`) ?? 0);
      if (delta !== 0) {
        opening.push({
          productId: product._id,
          size: variant.size,
          type: 'ADJUST',
          qty: Math.abs(delta),
          delta,
          actor: 'system:migration',
          note: 'Opening balance',
          createdAt,
        });
      }
    }
  }
  if (opening.length) await movements.insertMany(opening);
}

export const inventoryLedger: Migration = {
  id: '010-inventory-ledger',
  description: 'Create inventory ledger/reservation indexes and record opening balances for existing stock',
  async up(db: mongo.Db) {
    await db.collection('inventorymovements').createIndex({ productId: 1, size: 1, createdAt: -1 });
    await db.collection('inventorymovements').createIndex({ orderId: 1 });
    await db.collection('stockreservations').createIndex({ orderId: 1 }, { unique: true });
    await db.collection('stockreservations').createIndex({ status: 1, expiresAt: 1 });
    await recordOpeningBalances(db);
  },
};
