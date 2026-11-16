import { describe, expect, it } from 'vitest';
import { offerBadges, offerKindOf, type Offer } from './offers';

const piece = (productId: string) => ({
  productId,
  slug: productId,
  title: productId,
  category: 'Men',
  price: 100_000,
  size: 'M',
  stock: 3,
});

function offer(overrides: Partial<Offer>): Offer {
  return {
    id: 'o1',
    version: 1,
    name: 'Offer',
    description: '',
    kind: 'set',
    actionType: 'fixedBundle',
    summary: '',
    headline: '',
    terms: [],
    pieces: [],
    ...overrides,
  };
}

describe('offer contracts', () => {
  it('files a code under codes whatever it does, and a discount with a minimum spend under spend more', () => {
    expect(offerKindOf({ activation: 'code', action: { type: 'fixedBundle' } })).toBe('code');
    expect(offerKindOf({ activation: 'auto', action: { type: 'flatOff' } })).toBe('sale');
    expect(offerKindOf({ activation: 'auto', action: { type: 'flatOff' }, hasMinSpend: true })).toBe('spendMore');
    expect(offerKindOf({ activation: 'auto', action: { type: 'percentOff' }, hasMinSpend: true })).toBe('spendMore');
  });

  it('gives each piece one badge, preferring the set that names it', () => {
    const set = offer({
      id: 'set',
      name: 'Weekend Uniform',
      example: {
        lines: [
          { ...piece('shirt'), qty: 1 },
          { ...piece('jeans'), qty: 1 },
        ],
        listTotal: 709_800,
        total: 599_900,
        saving: 109_900,
        offerSaving: 109_900,
        shipping: 0,
        alsoApplied: [],
      },
    });
    const multi = offer({
      id: 'multi',
      name: 'Any 3 shirts',
      kind: 'multiBuy',
      actionType: 'mixAndMatch',
      pieces: [piece('shirt'), piece('tee')],
    });
    const badges = offerBadges([multi, set]);
    expect(badges.shirt).toMatchObject({ offerId: 'set', saving: 109_900 });
    expect(badges.jeans).toMatchObject({ offerId: 'set' });
    expect(badges.tee).toMatchObject({ offerId: 'multi', kind: 'multiBuy' });
    expect(badges.tee.saving).toBeUndefined();
  });

  it('badges a set with its own saving, not a spend tier its example bag also reached', () => {
    const set = offer({
      id: 'desk',
      name: 'Desk to dinner',
      example: {
        lines: [
          { ...piece('blazer'), qty: 1 },
          { ...piece('trousers'), qty: 1 },
        ],
        listTotal: 1_299_800,
        total: 1_044_905,
        saving: 254_895,
        offerSaving: 199_900,
        shipping: 0,
        alsoApplied: ['Spend more, save more'],
      },
    });
    expect(offerBadges([set]).blazer).toMatchObject({ offerId: 'desk', saving: 199_900 });
  });
});
