import { DEMO_CUSTOMER, shippingFor, type OrderStatus } from '@storefront/contracts';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { logger } from '../../core/logger';
import type { Env } from '../../core/config/env';
import { slugify } from '../../core/text';
import { hashPassword } from '../../modules/auth/auth.service';
import { UserModel } from '../../modules/auth/user.model';
import { ProductModel } from '../../modules/catalog/product.model';
import { ProductRepository } from '../../modules/catalog/product.repository';
import { recordOpeningBalances } from '../../modules/inventory/opening-balances';
import { generateOrderNumber } from '../../modules/orders/order-number';
import { OrderModel } from '../../modules/orders/order.model';
import { ReviewModel } from '../../modules/reviews/review.model';
import { seedDemoExperiments } from './demo-experiments';
import { DEMO_PRODUCTS } from './demo-products';
import { seedDemoPromotions } from './demo-promotions';

const rand = (n: number) => Math.floor(Math.random() * n);
const pick = <T>(arr: readonly T[]): T => arr[rand(arr.length)];

async function seedAdmin(env: Pick<Env, 'ADMIN_EMAIL' | 'ADMIN_PASSWORD'>) {
  if (!env.ADMIN_PASSWORD) {
    logger.warn('ADMIN_PASSWORD is not set; skipping admin account seed');
    return;
  }
  const existing = await UserModel.findOne({ email: env.ADMIN_EMAIL });
  if (!existing) {
    await UserModel.create({
      email: env.ADMIN_EMAIL,
      name: 'Store Admin',
      role: 'admin',
      passwordHash: await hashPassword(env.ADMIN_PASSWORD),
    });
    logger.info('Seeded admin account');
  } else if (!(await bcrypt.compare(env.ADMIN_PASSWORD, existing.passwordHash))) {
    existing.passwordHash = await hashPassword(env.ADMIN_PASSWORD);
    await existing.save();
    logger.info('Rotated admin password to match ADMIN_PASSWORD');
  }
}

async function seedCustomer(email: string, name: string, password: string) {
  return (await UserModel.findOne({ email })) ?? (await UserModel.create({ email, name, passwordHash: await hashPassword(password) }));
}

type OrderPath = OrderStatus[];

function pickOrderPath(daysAgo: number): OrderPath {
  const roll = Math.random();
  if (roll < 0.06) return ['created'];
  if (roll < 0.12) return ['created', 'cancelled'];
  if (roll < 0.16) return ['created', 'paid', 'refund_requested', 'refunded'];
  if (daysAgo > 7) return ['created', 'paid', 'packed', 'shipped', 'delivered'];
  if (daysAgo > 3)
    return pick([
      ['created', 'paid', 'packed', 'shipped'],
      ['created', 'paid', 'packed', 'shipped'],
      ['created', 'paid', 'packed'],
    ] as OrderPath[]);
  return pick([
    ['created', 'paid'],
    ['created', 'paid'],
  ] as OrderPath[]);
}

/**
 * Inserts every demo product whose slug is not in the catalog yet, with its opening stock on the ledger.
 * Existing products are never read back or modified, so admin edits, sales and stock levels survive.
 */
async function topUpCatalog() {
  const wanted = DEMO_PRODUCTS.map(p => ({ ...p, slug: slugify(p.title) }));
  const present = new Set((await ProductModel.find({ slug: { $in: wanted.map(p => p.slug) } }, { slug: 1 }).lean()).map(p => p.slug));
  const missing = wanted.filter(p => !present.has(p.slug));
  if (!missing.length) return [];
  const inserted = await ProductModel.insertMany(missing);
  await recordOpeningBalances(mongoose.connection.db!, { actor: 'system:seed', productIds: inserted.map(p => p._id) });
  return inserted;
}

export interface SeedResult {
  /** True when the catalog was empty, so demo orders and reviews were generated too. */
  catalogSeeded: boolean;
  /** Demo products inserted by this run (all of them on a fresh database, only the missing ones afterwards). */
  productsAdded: number;
}

/**
 * Idempotent, additive demo seed: ensures the admin and demo customer accounts, the demo promotions (including the
 * WELCOME10 and FLAT500 codes) and every demo product exist, inserting only what is missing. Historical orders and
 * reviews are generated only on a fresh catalog, never invented for an existing store.
 */
export async function seedDemoData(env: Pick<Env, 'ADMIN_EMAIL' | 'ADMIN_PASSWORD'>): Promise<SeedResult> {
  await seedAdmin(env);
  const customer = await seedCustomer(DEMO_CUSTOMER.email, DEMO_CUSTOMER.name, DEMO_CUSTOMER.password);
  await seedDemoPromotions();
  await seedDemoExperiments(mongoose.connection.db!);
  const freshCatalog = (await ProductModel.countDocuments()) === 0;
  const products = await topUpCatalog();
  if (!freshCatalog) {
    if (products.length) logger.info({ added: products.length }, 'Topped up the demo catalog with new products');
    return { catalogSeeded: false, productsAdded: products.length };
  }

  const buyerNames = ['Aarav Shah', 'Meera Iyer', 'Kabir Rao', 'Ananya Das'];
  const buyers = [customer];
  for (let i = 1; i <= buyerNames.length; i++) {
    buyers.push(await seedCustomer(`buyer${i}@demo.storefront.dev`, buyerNames[i - 1], 'Buyer@123'));
  }

  const now = Date.now();
  const orders = [];
  for (let i = 0; i < 110; i++) {
    const daysAgo = rand(35);
    const createdAt = new Date(now - daysAgo * 86_400_000 - rand(86_400_000));
    const buyer = pick(buyers);
    const items = Array.from({ length: 1 + rand(3) }, () => {
      const p = pick(products);
      const qty = 1 + rand(2);
      return {
        productId: p._id,
        title: p.title,
        image: p.images[0],
        price: p.price,
        size: pick(p.sizes).size,
        qty,
        slug: p.slug,
        markdownPerUnit: 0,
        discounts: [],
        lineTotal: p.price * qty,
      };
    });
    const subtotal = items.reduce((s, it) => s + it.price * it.qty, 0);
    const shipping = shippingFor(subtotal);
    const path = pickOrderPath(daysAgo);

    const statusHistory = [];
    let prev: string | null = null;
    let t = createdAt.getTime();
    let paidAt: Date | undefined;
    for (const st of path) {
      statusHistory.push({
        from: prev,
        to: st,
        by: prev === null ? `user:${buyer._id}` : 'system:seed',
        note: prev === null ? 'Order placed' : '',
        at: new Date(t),
      });
      if (st === 'paid') paidAt = new Date(t);
      prev = st;
      t += 3_600_000 * (4 + rand(20));
    }
    orders.push({
      orderNumber: generateOrderNumber(createdAt.getTime()),
      userId: buyer._id,
      items,
      address: {
        name: buyer.name,
        line1: `${10 + rand(90)} Residency Road`,
        city: pick(['Mumbai', 'Bengaluru', 'Delhi', 'Pune', 'Chennai']),
        state: pick(['MH', 'KA', 'DL', 'TN']),
        pincode: `5600${10 + rand(89)}`,
        phone: `98${10000000 + rand(89999999)}`,
      },
      subtotal,
      shipping,
      discount: 0,
      total: subtotal + shipping,
      status: path[path.length - 1],
      statusHistory,
      payment: { provider: 'demo', status: paidAt ? 'captured' : 'pending', razorpayPaymentId: paidAt ? `demo_seed_${i}` : undefined },
      paidAt,
      createdAt,
      updatedAt: new Date(t),
    });
  }
  await OrderModel.insertMany(orders);

  const productRepository = new ProductRepository();
  const comments = [
    'Exceptional quality — the fabric feels far above this price point.',
    'Fits true to size and the finishing is immaculate.',
    'Delivery was quick and the packaging felt premium.',
    'Subtle, versatile, and clearly built to last.',
    'Already ordered a second one in another colour.',
  ];
  for (const p of products.slice(0, 12)) {
    const reviewers = buyers.slice(0, 2 + rand(3));
    let total = 0;
    for (const b of reviewers) {
      const rating = 4 + rand(2);
      total += rating;
      await ReviewModel.create({ productId: p._id, userId: b._id, userName: b.name, rating, comment: pick(comments) });
    }
    await productRepository.applyRatingDelta(String(p._id), total, reviewers.length);
  }
  logger.info({ products: products.length, orders: orders.length }, 'Seeded demo catalog, orders and reviews');
  return { catalogSeeded: true, productsAdded: products.length };
}
