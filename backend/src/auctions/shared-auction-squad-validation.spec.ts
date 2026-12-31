
import { describe, expect, it } from 'vitest';
import {
  normalizeSharedAuctionRules,
  validateAuctionSquadPurchase,
} from './shared-auction-rules.js';

const rules = normalizeSharedAuctionRules({
  currency: 'INR',
  teamPurse: '10000.00',
  minimumSquadSize: 5,
  maximumSquadSize: 10,
  maximumOverseasPlayers: 3,
  bidIncrements: {
    mode: 'FIXED_EXACT',
    tiers: [{ below: 100, increment: 10 }],
    aboveLastTier: {
      mode: 'FIXED',
      increment: 20,
    },
  },
});

const input = {
  amount: 100,
  basePrice: '100.00',
  previousBid: null,
  remainingPurse: '500.00',
  currentSquadSize: 2,
  currentOverseasPlayers: 1,
  candidateIsOverseas: false,
  minimumPlayerPrice: '100.00',
};

describe('shared squad purchase validation', () => {
  it('accepts eligible affordable purchase', () => {
    expect(validateAuctionSquadPurchase(rules, input))
      .toBe(10000n);
  });

  it('accepts exact minimum reserve boundary', () => {
    expect(validateAuctionSquadPurchase(rules, {
      ...input,
      remainingPurse: '300.00',
    })).toBe(10000n);
  });

  it('rejects reserve shortfall of one cent', () => {
    expect(() => validateAuctionSquadPurchase(rules, {
      ...input,
      remainingPurse: '299.99',
    })).toThrow(/minimum squad reserve/);
  });

  it('accepts final required squad purchase', () => {
    expect(validateAuctionSquadPurchase(rules, {
      ...input,
      currentSquadSize: 4,
      remainingPurse: '100.00',
    })).toBe(10000n);
  });

  it('accepts domestic player at overseas limit', () => {
    expect(validateAuctionSquadPurchase(rules, {
      ...input,
      currentSquadSize: 4,
      currentOverseasPlayers: 3,
    })).toBe(10000n);
  });

  it('rejects overseas player above limit', () => {
    expect(() => validateAuctionSquadPurchase(rules, {
      ...input,
      currentSquadSize: 4,
      currentOverseasPlayers: 3,
      candidateIsOverseas: true,
    })).toThrow(/maximum overseas/);
  });

  it('rejects purchase when maximum squad is reached', () => {
    expect(() => validateAuctionSquadPurchase(rules, {
      ...input,
      currentSquadSize: 10,
    })).toThrow(/maximum squad/);
  });

  it('rejects unknown official player eligibility', () => {
    expect(() => validateAuctionSquadPurchase(rules, {
      ...input,
      candidateIsOverseas: null,
    })).toThrow(/missing player eligibility/);
  });

  it('supports custom auctions without overseas limits', () => {
    expect(validateAuctionSquadPurchase({
      ...rules,
      maximumOverseasPlayers: null,
    }, {
      ...input,
      currentSquadSize: 5,
      currentOverseasPlayers: 5,
      candidateIsOverseas: null,
    })).toBe(10000n);
  });

  it.each([
    { currentSquadSize: -1 },
    { currentSquadSize: 2.5 },
    { currentOverseasPlayers: -1 },
    { currentOverseasPlayers: 3 },
    { minimumPlayerPrice: '0.00' },
    { minimumPlayerPrice: '101.00' },
    { minimumPlayerPrice: 'invalid' },
    { amount: 101 },
    { remainingPurse: '99.99' },
  ])('rejects invalid purchase: %j', overrides => {
    expect(() => validateAuctionSquadPurchase(rules, {
      ...input,
      ...overrides,
    })).toThrow();
  });
});
