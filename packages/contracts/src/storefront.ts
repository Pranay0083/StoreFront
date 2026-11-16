/** Cache tags the storefront's pages are built under; the API names them when it revalidates. */
export const STOREFRONT_TAGS = {
  products: 'products',
  offers: 'offers',
  product: (slug: string) => `product:${slug}`,
  productId: (id: string) => `product-id:${id}`,
};

const KEY = '[A-Za-z0-9_.-]+';
const TAG_PATTERN = new RegExp(
  `^(?:${STOREFRONT_TAGS.products}|${STOREFRONT_TAGS.offers}|${STOREFRONT_TAGS.product(KEY)}|${STOREFRONT_TAGS.productId(KEY)})$`,
);

/** Whether a string is one of the tags above, so the storefront revalidates nothing else. */
export const isStorefrontTag = (tag: string): boolean => TAG_PATTERN.test(tag);

export const REVALIDATE_SECRET_HEADER = 'x-revalidate-secret';

/** Most tags one revalidation request may carry; the API splits larger sets. */
export const MAX_REVALIDATE_TAGS = 100;
