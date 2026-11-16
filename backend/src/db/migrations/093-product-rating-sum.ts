import type { Migration } from '../migration';

export const productRatingSum: Migration = {
  id: '093-product-rating-sum',
  description: 'Give every product a ratingSum and numReviews, so rating updates need no fallback for missing fields',
  async up(db) {
    await db.collection('products').updateMany({ $or: [{ ratingSum: { $exists: false } }, { numReviews: { $exists: false } }] }, [
      {
        $set: {
          numReviews: { $ifNull: ['$numReviews', 0] },
          ratingSum: { $ifNull: ['$ratingSum', { $multiply: [{ $ifNull: ['$rating', 0] }, { $ifNull: ['$numReviews', 0] }] }] },
        },
      },
    ]);
  },
};
