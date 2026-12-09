import { z } from 'zod';
import { PaiseSchema, type Paise } from './money';

/** The store's departments; together they are the whole catalogue. */
export const PRODUCT_CATEGORIES = ['Men', 'Women', 'Footwear', 'Accessories'] as const;
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

export const PRODUCT_SORTS = ['price-asc', 'price-desc', 'newest', 'rating'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

const SizeVariantSchema = z.object({
  size: z.string({ required_error: 'Size name is required' }),
  stock: z.number({ required_error: 'Stock quantity is required' }).int('Stock must be a whole number').min(0, 'Stock cannot be negative'),
});
type SizeVariant = z.infer<typeof SizeVariantSchema>;

/** A product's sizes with their unit counters. */
interface Stocked<S extends SizeVariant = SizeVariant> {
  sizes?: readonly S[] | null;
}

/** A size is in stock with at least one unit; `minStock` asks for more (clearance targets deep stock). */
const atLeast = (minStock: number) => (s: SizeVariant) => s.stock >= Math.max(1, minStock);

/** Units in stock for one size of a product; undefined when the product or the size does not exist. */
export const stockOf = (product: Stocked | null | undefined, size: string) => product?.sizes?.find(s => s.size === size)?.stock;

/** The first size holding at least `minStock` units. */
export const firstSizeInStock = <S extends SizeVariant>(product: Stocked<S>, minStock = 1): S | undefined =>
  product.sizes?.find(atLeast(minStock));

/** The sizes a customer can buy right now. */
export const sizesInStock = (product: Stocked): string[] => (product.sizes ?? []).filter(atLeast(1)).map(s => s.size);

export const isInStock = (product: Stocked): boolean => firstSizeInStock(product) !== undefined;

/** Below this many units a size is running low: the admin views and the API's StockLow alerts use it. */
export const LOW_STOCK_THRESHOLD = 5;

export const isLowStock = (stock: number, threshold = LOW_STOCK_THRESHOLD): boolean => stock < threshold;

/** Hosts the web app can display product images from. frontend/next.config.mjs `images.remotePatterns` lists the same hosts. */
export const IMAGE_HOSTS = ['images.unsplash.com', 'images.pexels.com'] as const;
export const IMAGE_URL_HINT =
  'Use a direct image link from images.unsplash.com or images.pexels.com (on Unsplash, right-click the photo and choose "Copy image address")';

export function isAllowedImageUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && (IMAGE_HOSTS as readonly string[]).includes(hostname);
  } catch {
    return false;
  }
}

export const ProductInputSchema = z
  .object({
    title: z.string({ required_error: 'Product title is required' }).min(2, 'Title must be at least 2 characters'),
    slug: z.string().min(2, 'Slug must be at least 2 characters').optional(),
    description: z.string().default(''),
    category: z.string({ required_error: 'Category is required' }).min(2, 'Category must be at least 2 characters'),
    price: PaiseSchema.positive('Price must be greater than 0'),
    compareAtPrice: PaiseSchema.positive('Compare at price must be greater than 0').optional().nullable(),
    images: z
      .array(z.string().url('Image must be a valid URL').refine(isAllowedImageUrl, IMAGE_URL_HINT))
      .min(1, 'At least one image is required'),
    sizes: z.array(SizeVariantSchema).min(1, 'At least one size is required'),
    featured: z.boolean().default(false),
  })
  .strict();
export type ProductInput = z.infer<typeof ProductInputSchema>;

const optionalNumber = z.coerce.number().nonnegative().optional().catch(undefined);

export const ProductListQuerySchema = z.object({
  category: z.string().optional(),
  size: z.string().optional(),
  minPrice: optionalNumber,
  maxPrice: optionalNumber,
  q: z.string().max(200).optional(),
  sort: z.enum(PRODUCT_SORTS).optional().catch(undefined),
  featured: z
    .string()
    .optional()
    .transform(v => v === 'true'),
  page: z.coerce
    .number()
    .int()
    .catch(1)
    .transform(n => Math.max(1, n)),
  limit: z.coerce
    .number()
    .int()
    .catch(24)
    .transform(n => Math.min(48, Math.max(1, n))),
  /** Opaque keyset cursor from a previous page's `nextCursor`; takes precedence over `page`. */
  cursor: z.string().max(512).optional(),
});
export type ProductListQuery = z.infer<typeof ProductListQuerySchema>;

export interface Product {
  _id: string;
  title: string;
  slug: string;
  description: string;
  category: string;
  price: Paise;
  compareAtPrice?: Paise | null;
  images: string[];
  sizes: SizeVariant[];
  featured: boolean;
  rating: number;
  numReviews: number;
}

export interface ProductListResponse {
  items: Product[];
  total: number;
  page: number;
  pages: number;
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
  /** Present on text searches: counts per category and in-stock size within the results. */
  facets?: SearchFacets;
}

export interface FacetCount {
  value: string;
  count: number;
}

export interface SearchFacets {
  categories: FacetCount[];
  sizes: FacetCount[];
}

export interface ProductSuggestion {
  slug: string;
  title: string;
  category: string;
  price: Paise;
}

export interface Category {
  name: string;
  count: number;
}

export const ReviewInputSchema = z
  .object({
    productId: z.string({ required_error: 'Product ID is required' }),
    rating: z
      .number({ required_error: 'Rating is required' })
      .int('Rating must be a whole number')
      .min(1, 'Minimum rating is 1')
      .max(5, 'Maximum rating is 5'),
    comment: z.string().max(1000, 'Comment cannot exceed 1000 characters').default(''),
  })
  .strict();
export type ReviewInput = z.infer<typeof ReviewInputSchema>;

export interface Review {
  _id: string;
  userName: string;
  rating: number;
  comment: string;
  verifiedPurchase: boolean;
  createdAt: string;
}
