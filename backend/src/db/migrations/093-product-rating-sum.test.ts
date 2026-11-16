import mongoose from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { useDatabase } from '../../../test/helpers/db';
import { productRatingSum } from './093-product-rating-sum';

const db = () => mongoose.connection.db!;

describe('093-product-rating-sum', () => {
  useDatabase();
  beforeEach(() => db().dropDatabase());

  it('fills in missing rating aggregates and leaves existing ones alone', async () => {
    await db()
      .collection('products')
      .insertMany([
        { slug: 'new', rating: 0 },
        { slug: 'reviewed-before-sum', rating: 4.5, numReviews: 2 },
        { slug: 'current', rating: 4, numReviews: 3, ratingSum: 13 },
      ]);

    await productRatingSum.up(db());
    await productRatingSum.up(db());

    const rows = await db()
      .collection('products')
      .find({}, { sort: { slug: 1 } })
      .toArray();
    expect(rows.map(r => [r.slug, r.ratingSum, r.numReviews])).toEqual([
      ['current', 13, 3],
      ['new', 0, 0],
      ['reviewed-before-sum', 9, 2],
    ]);
  });
});
