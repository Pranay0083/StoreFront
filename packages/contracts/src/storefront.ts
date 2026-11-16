/** Cache tags the storefront's pages are built under; the API names them when it revalidates. */
export const STOREFRONT_TAGS = {
  products: 'products',
  offers: 'offers',
  product: (slug: string) => `product:${slug}`,
  productId: (id: string) => `product-id:${id}`,
};

export const REVALIDATE_SECRET_HEADER = 'x-revalidate-secret';

/** Most tags one revalidation request may carry; the API splits larger sets. */
export const MAX_REVALIDATE_TAGS = 100;
