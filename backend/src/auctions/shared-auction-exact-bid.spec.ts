
import { describe, expect, it } from 'vitest';
import {
  calculateExactNextBid,
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

const rules = normalizeSharedAuctionRules({
  currency: 'INR',
  teamPurse: '1200000000.00',
  minimumSquadSize: 18,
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

describe('shared exact bid calculation', () => {
  it.each([
    [1000n, null, 1000n],
    [1000n, 1000n, 2000n],
    [1000n, 9999n, 10999n],
    [1000n, 10000n, 12000n],
    [1000n, 19999n, 21999n],
    [1000n, 20000n, 25000n],
    [1000n, 50000n, 55000n],
  ])('calculates exact next bid', (base, previous, expected) => {
    expect(
      calculateExactNextBid(rules, base, previous),
    ).toBe(expected);
  });

  it.each([
    [0n, null],
    [-1n, null],
    [1000n, 999n],
    [1000n, -1n],
    [1000000000000n, null],
    [1000n, 999999999999n],
  ])('rejects invalid monetary state', (base, previous) => {
    expect(() =>
      calculateExactNextBid(rules, base, previous),
    ).toThrow();
  });
});
