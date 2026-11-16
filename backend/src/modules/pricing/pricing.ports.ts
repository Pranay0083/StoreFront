import { isObjectId, type Paise, type ProductSelector } from '@storefront/contracts';
import type { ProductRecord } from '../catalog/product.model';
import type { ProductRepository } from '../catalog/product.repository';

export interface CatalogProduct {
  id: string;
  slug: string;
  title: string;
  category: string;
  price: Paise;
  image?: string;
  createdAt: Date;
  sizes: Array<{ size: string; stock: number }>;
}

export interface PieceQuery {
  /** A size must have at least this many units (clearance targets deep stock). Default 1. */
  minStock?: number;
  /** Only products listed before this moment (clearance targets long-listed pieces). */
  createdBefore?: Date;
}

/** What pricing (and the offers read model) needs from the catalog. Prices always come from here, never from the client. */
export interface PricingCatalog {
  findByIds(ids: readonly string[]): Promise<CatalogProduct[]>;
  /** Cheapest in-stock products matching any of the selectors; no selectors match every product. */
  findMatching(selectors: readonly ProductSelector[], limit: number, query?: PieceQuery): Promise<CatalogProduct[]>;
}

/** What pricing needs from orders, for segments such as first-time customers. */
export interface CustomerHistory {
  completedOrderCount(userId: string): Promise<number>;
}

const toCatalogProduct = (p: ProductRecord): CatalogProduct => ({
  id: String(p._id),
  slug: p.slug,
  title: p.title,
  category: p.category,
  price: p.price,
  ...(p.images?.[0] && { image: p.images[0] }),
  createdAt: p.createdAt,
  sizes: p.sizes.map(s => ({ size: s.size, stock: s.stock })),
});

/** Pricing's view of the catalog. */
export class CatalogPricingSource implements PricingCatalog {
  constructor(private readonly products: Pick<ProductRepository, 'findManyByIds' | 'findCheapestInStock'>) {}

  async findByIds(ids: readonly string[]): Promise<CatalogProduct[]> {
    const valid = ids.filter(isObjectId);
    return valid.length ? (await this.products.findManyByIds(valid)).map(toCatalogProduct) : [];
  }

  async findMatching(selectors: readonly ProductSelector[], limit: number, query: PieceQuery = {}): Promise<CatalogProduct[]> {
    return (await this.products.findCheapestInStock(selectors, { limit, ...query })).map(toCatalogProduct);
  }
}
