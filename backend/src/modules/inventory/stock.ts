/** Mongo filter for products with a size holding at least `minStock` units (that one size, when given). */
export const inStockFilter = (options: { size?: string; minStock?: number } = {}) => ({
  sizes: { $elemMatch: { ...(options.size && { size: options.size }), stock: { $gte: Math.max(1, options.minStock ?? 1) } } },
});

/** Mongo match for one unwound size that is in stock. */
export const SIZE_IN_STOCK = { 'sizes.stock': { $gte: 1 } } as const;
