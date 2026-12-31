
import { describe, expect, it } from 'vitest';
import {
  auctionBidAmountToMinorUnits,
  normalizeSharedAuctionRules,
  validateExactAuctionBid,
} from './shared-auction-rules.js';

const rules = normalizeSharedAuctionRules({
  currency: 'INR',
  teamPurse: '1000000.00',
  minimumSquadSize: 10,
  maximumSquadSize: 25,
  maximumOverseasPlayers: 8,
  bidIncrements: {
    mode: 'FIXED_EXACT',
    tiers: [
      { below: 100, increment: 10 },
      { below: 200, increment: 20 },
    ],
    aboveLastTier: {
      mode: 'FIXED',
      increment: 50,
    },
  },
});

const input = {
  amount: 50,
  basePrice: '50.00',
  previousBid: null,
  remainingPurse: '1000.00',
};

describe('shared exact bid validation', () => {
  it('accepts exact opening bid', () => {
    expect(validateExactAuctionBid(rules, input))
      .toBe(5000n);
  });

  it('accepts exact subsequent bid', () => {
    expect(validateExactAuctionBid(rules, {
      ...input,
      amount: 60,
      previousBid: '50.00',
    })).toBe(6000n);
  });

  it('accepts exact tier boundary increment', () => {
    expect(validateExactAuctionBid(rules, {
      ...input,
      amount: 120,
      previousBid: '100.00',
    })).toBe(12000n);
  });

  it('accepts bid equal to available purse', () => {
    expect(validateExactAuctionBid(rules, {
      ...input,
      remainingPurse: '50.00',
    })).toBe(5000n);
  });

  it.each([
    { amount: 49 },
    { amount: 51 },
    { amount: 60 },
    { amount: 0 },
    { amount: -50 },
    { amount: 50.001 },
    { amount: NaN },
    { amount: Infinity },
    { amount: '50' },
    { amount: 50, remainingPurse: '49.99' },
    { remainingPurse: '1000000.01' },
    { previousBid: '49.00' },
    { previousBid: 'invalid' },
    { basePrice: '0.00' },
    { remainingPurse: '-1.00' },
  ])('rejects invalid bid: %j', overrides => {
    expect(() => validateExactAuctionBid(rules, {
      ...input,
      ...overrides,
    })).toThrow();
  });

  it.each([
    [0.01, 1n],
    [1.23, 123n],
    [100.01, 10001n],
    [9999999999.99, 999999999999n],
  ])('converts exact monetary amount', (amount, expected) => {
    expect(auctionBidAmountToMinorUnits(amount))
      .toBe(expected);
  });

  it.each([
    0, -1, NaN, Infinity, 1.001,
    10000000000, '50', null,
  ])('rejects invalid request amount: %j', amount => {
    expect(() => auctionBidAmountToMinorUnits(amount))
      .toThrow();
  });
});
