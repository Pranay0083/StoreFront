import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { migrations } from '../src/db/migrations';
import { Migrator } from '../src/db/migrator';
import { createProduct } from './helpers/factories';
import { useTestApp } from './helpers/app';
import * as inventoryService from '../src/modules/inventory/inventory.service';

useTestApp();

describe('migrations', () => {
  it('re-apply cleanly on an existing database and baseline the inventory ledger', async () => {
    await createProduct();
    const db = mongoose.connection.db!;
    await db.collection('migrations').deleteMany({});

    const applied = await new Migrator(db, migrations).up();
    expect(applied).toEqual(expect.arrayContaining(['010-inventory-ledger', '011-order-consistency-indexes']));
    expect(await inventoryService.reconcile()).toMatchObject({ ok: true, variantsChecked: 2 });

    const ttl = (await db.collection('idempotencykeys').indexes()).find(i => i.key.createdAt === 1);
    expect(ttl?.expireAfterSeconds).toBe(86_400);
  });

  it('create exactly the indexes the schemas declare, so tests run on the production index set', async () => {
    const db = mongoose.connection.db!;
    await db.dropDatabase();
    await new Migrator(db, migrations).up();
    const differences: Record<string, unknown> = {};
    for (const model of Object.values(mongoose.models)) {
      const { toCreate, toDrop } = await model.diffIndexes();
      if (toCreate.length || toDrop.length) differences[model.collection.name] = { toCreate, toDrop };
    }
    expect(differences).toEqual({});
  });
});
