import type { Paise, ProductSelector } from '@storefront/contracts';
import { moduleLogger } from '../../core/logger';
import type { ProductRecord } from '../catalog/product.model';
import * as products from '../catalog/product.repository';

/*
 * Pricing's view of the catalog. Prices always come from here, never from the client, and the
 * pricing domain only ever sees these plain objects, so it has no database dependency.
 */

const log = moduleLogger('pricing.catalog');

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

/** Transitional: offers is still a class and receives this module as a dependency of this shape. */
export interface PricingCatalog {
  findByIds(ids: readonly string[]): Promise<CatalogProduct[]>;
  /** Cheapest in-stock products matching any of the selectors; no selectors match every product. */
  findMatching(selectors: readonly ProductSelector[], limit: number, query?: PieceQuery): Promise<CatalogProduct[]>;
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

export async function findByIds(ids: readonly string[]): Promise<CatalogProduct[]> {
  if (!ids.length) return [];
  log.debug({ products: ids.length }, 'Catalog: loading the cart’s products and their current prices');
  return (await products.findManyByIds(ids)).map(toCatalogProduct);
}

/** Cheapest in-stock products matching any of the selectors; no selectors match every product. */
export async function findMatching(
  selectors: readonly ProductSelector[],
  limit: number,
  query: PieceQuery = {},
): Promise<CatalogProduct[]> {
  log.debug({ selectors: selectors.length, limit, ...query }, 'Catalog: finding the cheapest in-stock pieces these offers can use');
  return (await products.findCheapestInStock(selectors, { limit, ...query })).map(toCatalogProduct);
}
