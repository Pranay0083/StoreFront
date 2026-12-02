import { lineKey, MAX_CART_LINES, MAX_LINE_QTY, toCartLine, type CartItem, type CartLine, stockOf } from '@storefront/contracts';
import { moduleLogger } from '../../core/logger';
import * as products from '../catalog/product.repository';
import * as carts from './cart.repository';

/*
 * The bag: a signed-in user's lines are saved as {productId, size, qty} only; titles, prices and
 * stock are always read from the catalog when the bag is shown, so they can never be stale or forged.
 */

const log = moduleLogger('cart');

const summarize = (lines: readonly CartLine[]) => lines.map(l => `${String(l.productId)}/${l.size} x${l.qty}`);

/** Merges duplicate lines, caps each line's quantity and the number of lines. */
export function normalize(lines: CartLine[]): CartLine[] {
  const merged = new Map<string, CartLine>();
  for (const line of lines) {
    const existing = merged.get(lineKey(line));
    merged.set(lineKey(line), { ...toCartLine(line), qty: Math.min(MAX_LINE_QTY, (existing?.qty ?? 0) + line.qty) });
  }
  return [...merged.values()].slice(0, MAX_CART_LINES);
}

/** Fills in title, image, price and stock from the catalog; lines for deleted products are dropped. */
export async function hydrate(lines: CartLine[]): Promise<CartItem[]> {
  if (!lines.length) {
    log.debug('Hydrate: empty bag, nothing to look up');
    return [];
  }
  log.debug({ lines: summarize(lines) }, 'Hydrate: loading the products of these lines from the catalog');
  const found = await products.findManyByIds([...new Set(lines.map(l => String(l.productId)))]);
  const byId = new Map(found.map(p => [String(p._id), p]));
  const items = lines.flatMap(line => {
    const product = byId.get(String(line.productId));
    if (!product) return [];
    const stock = stockOf(product, line.size) ?? 0;
    return [
      {
        productId: String(product._id),
        size: line.size,
        qty: line.qty,
        title: product.title,
        image: product.images[0] ?? '',
        price: product.price,
        slug: product.slug,
        stock,
        available: stock >= line.qty,
      },
    ];
  });
  log.debug(
    { lines: lines.length, kept: items.length, unavailable: items.filter(i => !i.available).length },
    'Hydrate: done (lines of deleted products are dropped)',
  );
  return items;
}

export async function getItems(userId: string): Promise<CartItem[]> {
  log.debug({ userId }, 'Get bag: loading the saved lines');
  const cart = await carts.findByUser(userId);
  return hydrate((cart?.items ?? []).map(i => ({ productId: String(i.productId), size: i.size, qty: i.qty })));
}

export async function replaceItems(userId: string, lines: CartLine[]): Promise<CartItem[]> {
  log.debug({ userId, lines: lines.length }, 'Save bag: normalizing and pricing the new lines');
  const items = await hydrate(normalize(lines));
  await carts.replaceLines(userId, items.map(toCartLine));
  log.debug({ userId, saved: items.length }, 'Save bag: done');
  return items;
}

export function clear(userId: string): Promise<void> {
  log.debug({ userId }, 'Clear bag: emptying it after checkout');
  return carts.clear(userId);
}
