interface SizeStock {
  size: string;
  stock: number;
}

/** A product's sizes with their unit counters, as stored on the product document. */
interface Stocked<S extends SizeStock = SizeStock> {
  sizes?: readonly S[] | null;
}

/** A size is in stock with at least one unit; `minStock` asks for more (clearance targets deep stock). */
const atLeast = (minStock: number) => (s: SizeStock) => s.stock >= Math.max(1, minStock);

/** Units in stock for one size of a product; undefined when the product or the size does not exist. */
export const stockOf = (product: Stocked | null | undefined, size: string) => product?.sizes?.find(s => s.size === size)?.stock;

/** The first size holding at least `minStock` units. */
export const firstSizeInStock = <S extends SizeStock>(product: Stocked<S>, minStock = 1): S | undefined =>
  product.sizes?.find(atLeast(minStock));

/** The sizes a customer can buy right now. */
export const sizesInStock = (product: Stocked): string[] => (product.sizes ?? []).filter(atLeast(1)).map(s => s.size);

export const isInStock = (product: Stocked): boolean => firstSizeInStock(product) !== undefined;

/** Mongo filter for products with a size holding at least `minStock` units (that one size, when given). */
export const inStockFilter = (options: { size?: string; minStock?: number } = {}) => ({
  sizes: { $elemMatch: { ...(options.size && { size: options.size }), stock: { $gte: Math.max(1, options.minStock ?? 1) } } },
});

/** Mongo match for one unwound size that is in stock. */
export const SIZE_IN_STOCK = { 'sizes.stock': { $gte: 1 } } as const;
