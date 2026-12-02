import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { ProductModel } from '../src/modules/catalog/product.model';
import { recordOpeningBalances } from '../src/modules/inventory/opening-balances';
import { ADDRESS, createProduct, createUser } from './helpers/factories';
import { API, bearer, useTestApp } from './helpers/app';
import * as catalogService from '../src/modules/catalog/catalog.service';

const t = useTestApp();

describe('catalog read cache', () => {
  it('serves repeated reads from cache, per distinct query', async () => {
    const product = await createProduct({ title: 'Cached Tee', price: 100_000 });
    const price = async (path: string) => (await t.http().get(`${API}${path}`).expect(200)).body;
    expect((await price(`/products/${product.slug}`)).price).toBe(100_000);
    expect((await price('/products?category=Men&sort=price-asc')).items[0].price).toBe(100_000);

    await ProductModel.updateOne({ _id: product._id }, { $set: { price: 120_000 } });
    expect((await price(`/products/${product.slug}`)).price).toBe(100_000);
    expect((await price('/products?sort=price-asc&category=Men')).items[0].price).toBe(100_000);
    expect((await price('/products?category=Men&sort=price-desc')).items[0].price).toBe(120_000);
  });

  it('invalidates on admin writes so price changes are visible immediately', async () => {
    const admin = await createUser({ role: 'admin' });
    const product = await createProduct({ title: 'Repriced Tee', price: 100_000 });
    expect((await t.http().get(`${API}/products/${product.slug}`)).body.price).toBe(100_000);

    await t.http().put(`${API}/products/${product._id}`).set(bearer(admin.token)).send({ price: 80_000 }).expect(200);
    expect((await t.http().get(`${API}/products/${product.slug}`)).body.price).toBe(80_000);
  });

  it('invalidates when checkout moves stock, via the StockChanged event', async () => {
    const buyer = await createUser();
    const product = await createProduct({ title: 'Last Units Tee' });
    await recordOpeningBalances(mongoose.connection.db!);
    const stockM = async () =>
      (await t.http().get(`${API}/products/${product.slug}`)).body.sizes.find((s: { size: string }) => s.size === 'M').stock;
    expect(await stockM()).toBe(10);

    await t
      .http()
      .post(`${API}/orders`)
      .set(bearer(buyer.token))
      .send({ address: ADDRESS, items: [{ productId: String(product._id), size: 'M', qty: 3 }] })
      .expect(201);
    expect(await stockM()).toBe(10);
    await t.settle();
    expect(await stockM()).toBe(7);
  });

  it('invalidates when a product changes behind the cache, via the ProductChanged event', async () => {
    const product = await createProduct({ title: 'Imported Tee', price: 100_000 });
    expect((await t.http().get(`${API}/products/${product.slug}`)).body.price).toBe(100_000);

    await catalogService.update(String(product._id), { price: 90_000 }, 'admin:test');
    await t.settle();
    expect((await t.http().get(`${API}/products/${product.slug}`)).body.price).toBe(90_000);
  });

  it('does not cache misses', async () => {
    await t.http().get(`${API}/products/not-yet`).expect(404);
    await createProduct({ title: 'Not Yet' });
    await t.http().get(`${API}/products/not-yet`).expect(200);
  });
});
