import type { Paise } from './money';

export type RecommendationSource = 'frequently-bought-together' | 'category-bestsellers';

/** Most recommendations one product page may ask for. */
export const MAX_RECOMMENDATIONS = 12;

export interface RecommendedProduct {
  _id: string;
  title: string;
  slug: string;
  price: Paise;
  compareAtPrice?: Paise | null;
  images: string[];
  category: string;
  rating: number;
  numReviews: number;
  /** Association strength, for frequently-bought-together picks. */
  score?: { confidence: number; lift: number; pairCount: number };
}

export interface Recommendations {
  productId: string;
  source: RecommendationSource;
  items: RecommendedProduct[];
}
