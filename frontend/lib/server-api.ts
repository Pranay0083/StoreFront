import { api, ApiError } from '@/lib/api';
import {
  STOREFRONT_TAGS,
  toCartLine,
  type BundleOffer,
  type CartLine,
  type Category,
  type OffersResponse,
  type PriceQuote,
  type Product,
  type ProductListResponse,
  type Recommendations,
  type Review,
} from '@storefront/contracts';

/** Cached for this long unless the API revalidates the tag sooner (see app/api/revalidate). */
const CATALOG_REVALIDATE_SECONDS = 300;

/**
 * Offers start and stop on a schedule; the API revalidates the tag at each start and end, and this
 * shorter backstop bounds a missed call.
 */
const OFFERS_REVALIDATE_SECONDS = 120;

const get = <T>(path: string, cacheTags: string[], revalidate = CATALOG_REVALIDATE_SECONDS) =>
  api<T>(path, { next: { revalidate, tags: cacheTags } });

async function orNull<T>(load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/** The `…OrNone` loaders never throw: a page renders without that block when the API cannot be reached. */
export const serverApi = {
  products: (query: URLSearchParams) => get<ProductListResponse>(`/products?${query.toString()}`, [STOREFRONT_TAGS.products]),
  featuredOrNone: (): Promise<Product[]> =>
    get<ProductListResponse>('/products?featured=true&limit=8', [STOREFRONT_TAGS.products])
      .then(d => d.items)
      .catch(() => []),
  categories: () => get<Category[]>('/products/categories', [STOREFRONT_TAGS.products]),
  categoriesOrNone: (): Promise<Category[]> => serverApi.categories().catch(() => []),
  /** Null when there is no such product; throws when the API cannot be reached. */
  product: (slug: string) => orNull(get<Product>(`/products/${encodeURIComponent(slug)}`, [STOREFRONT_TAGS.product(slug)])),
  productOrNone: (slug: string): Promise<Product | null> => serverApi.product(slug).catch(() => null),
  reviewsOrNone: (productId: string): Promise<Review[]> =>
    get<Review[]>(`/reviews/product/${productId}`, [STOREFRONT_TAGS.productId(productId)]).catch(() => []),
  bundlesOrNone: (productId: string): Promise<BundleOffer[]> =>
    get<{ productId: string; offers: BundleOffer[] }>(`/pricing/products/${productId}/bundles`, [
      STOREFRONT_TAGS.productId(productId),
      STOREFRONT_TAGS.products,
      STOREFRONT_TAGS.offers,
    ])
      .then(d => d.offers)
      .catch(() => []),
  /** Live, advertised offers with their pieces and worked examples (the offers read model). */
  offersOrNone: (): Promise<Pick<OffersResponse, 'offers'>> =>
    get<OffersResponse>('/offers', [STOREFRONT_TAGS.offers], OFFERS_REVALIDATE_SECONDS).catch(() => ({ offers: [] })),
  recommendationsOrNone: (productId: string): Promise<Recommendations | null> =>
    get<Recommendations>(`/products/${productId}/recommendations?limit=4`, [
      STOREFRONT_TAGS.productId(productId),
      STOREFRONT_TAGS.products,
    ]).catch(() => null),
  /** A fresh quote for these lines, never cached: prices depend on the moment and the live offers. */
  quoteOrNone: (lines: CartLine[]): Promise<PriceQuote | null> =>
    api<PriceQuote>('/pricing/quote', {
      method: 'POST',
      cache: 'no-store',
      body: JSON.stringify({ items: lines.map(toCartLine), codes: [] }),
    }).catch(() => null),
  /** Every product slug, walking the keyset cursor; used by the sitemap. */
  async allProducts(): Promise<Product[]> {
    const all: Product[] = [];
    let cursor: string | null = null;
    do {
      const q = new URLSearchParams({ limit: '48', sort: 'newest' });
      if (cursor) q.set('cursor', cursor);
      const page = await this.products(q);
      all.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor && all.length < 5_000);
    return all;
  },
};
