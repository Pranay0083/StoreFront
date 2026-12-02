import { lineKey, MAX_CART_LINES, MAX_LINE_QTY, toCartLine, type CartItem, type CartLine, stockOf } from '@storefront/contracts';
import type * as productRepository from '../catalog/product.repository';
import type { CartRepository } from './cart.repository';

// Transitional: this class still receives the product repository (now a function module) as a dependency.
type ProductRepository = typeof productRepository;

export class CartService {
  constructor(
    private readonly carts: CartRepository,
    private readonly products: ProductRepository,
  ) {}

  static normalize(lines: CartLine[]): CartLine[] {
    const merged = new Map<string, CartLine>();
    for (const line of lines) {
      const existing = merged.get(lineKey(line));
      merged.set(lineKey(line), { ...toCartLine(line), qty: Math.min(MAX_LINE_QTY, (existing?.qty ?? 0) + line.qty) });
    }
    return [...merged.values()].slice(0, MAX_CART_LINES);
  }

  /** Fills in title, image, price and stock from the catalog; lines for deleted products are dropped. */
  async hydrate(lines: CartLine[]): Promise<CartItem[]> {
    if (!lines.length) return [];
    const products = await this.products.findManyByIds([...new Set(lines.map(l => String(l.productId)))]);
    const byId = new Map(products.map(p => [String(p._id), p]));
    return lines.flatMap(line => {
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
  }

  async getItems(userId: string): Promise<CartItem[]> {
    const cart = await this.carts.findByUser(userId);
    return this.hydrate((cart?.items ?? []).map(i => ({ productId: String(i.productId), size: i.size, qty: i.qty })));
  }

  async replaceItems(userId: string, lines: CartLine[]): Promise<CartItem[]> {
    const items = await this.hydrate(CartService.normalize(lines));
    await this.carts.replaceLines(userId, items.map(toCartLine));
    return items;
  }

  clear(userId: string): Promise<void> {
    return this.carts.clear(userId);
  }
}
