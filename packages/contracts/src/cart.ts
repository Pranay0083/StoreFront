import { z } from 'zod';
import { ObjectIdSchema } from './ids';
import type { Product } from './catalog';
import type { Paise } from './money';

export const MAX_CART_LINES = 50;
export const MAX_LINE_QTY = 20;

/** The most of one size a bag line may hold: the per-line limit, or fewer when that is all the stock. */
export const maxLineQty = (stock?: number): number => Math.max(1, Math.min(MAX_LINE_QTY, stock ?? MAX_LINE_QTY));

/** What the client may tell the server about a cart: references only, never prices or titles. */
export const CartLineSchema = z.object({
  productId: ObjectIdSchema,
  size: z.string({ required_error: 'Size is required' }).min(1, 'Size is required').max(20, 'Size is too long'),
  qty: z
    .number({ required_error: 'Quantity is required' })
    .int('Quantity must be a whole number')
    .min(1, 'Quantity must be at least 1')
    .max(MAX_LINE_QTY, `Quantity cannot exceed ${MAX_LINE_QTY} per item`),
});
export type CartLine = z.infer<typeof CartLineSchema>;

export const UpdateCartSchema = z
  .object({
    items: z.array(CartLineSchema).max(MAX_CART_LINES, `Cart cannot exceed ${MAX_CART_LINES} distinct items`),
  })
  .strict();
export type UpdateCartInput = z.infer<typeof UpdateCartSchema>;

/** A cart line with catalog data filled in by the server (or a local snapshot until it is). */
export interface CartItem extends CartLine {
  title: string;
  image: string;
  price: Paise;
  slug: string;
  /** Units currently in stock for this size, as last reported by the server. */
  stock?: number;
  available?: boolean;
}

export interface CartResponse {
  items: CartItem[];
}

/** Identifies a line in a bag: one per product and size. */
export const lineKey = (l: { productId: string; size: string }) => `${l.productId}::${l.size}`;

export const toCartLine = ({ productId, size, qty }: CartLine): CartLine => ({ productId, size, qty });

/** The catalog details a bag line shows for a piece until the server reprices it. */
type CartPiece = Pick<CartItem, 'productId' | 'title' | 'price' | 'slug' | 'stock'> & { image?: string };

/** A bag line for `qty` of one size of a piece (its `stock` is that size's). */
export const cartItemOf = (piece: CartPiece, size: string, qty = 1): CartItem => ({
  productId: piece.productId,
  size,
  qty,
  title: piece.title,
  image: piece.image ?? '',
  price: piece.price,
  slug: piece.slug,
  stock: piece.stock,
});

/** A bag line for `qty` of one size of a product. */
export const cartItemFor = (product: Product, size: string, qty = 1): CartItem =>
  cartItemOf(
    {
      productId: product._id,
      title: product.title,
      image: product.images[0],
      price: product.price,
      slug: product.slug,
      stock: product.sizes.find(s => s.size === size)?.stock,
    },
    size,
    qty,
  );
