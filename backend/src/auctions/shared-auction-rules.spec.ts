import { describe, expect, it } from 'vitest';
import {
  exactAuctionMoney,
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

const valid = {
  currency: 'INR',
  teamPurse: '1250000000.00',
  minimumSquadSize: 18,
  maximumSquadSize: 25,
  maximumOverseasPlayers: 8,
  bidIncrements: {
    mode: 'FIXED_EXACT',
    tiers: [
      { below: 10000000, increment: 500000 },
      { below: 20000000, increment: 1000000 },
    ],
    aboveLastTier: {
      mode: 'FIXED',
      increment: 2000000,
    },
  },
};

describe('shared auction rule contract', () => {
  it('normalizes exact official monetary values', () => {
    const rules = normalizeSharedAuctionRules(valid);

    expect(rules.teamPurse).toBe(125000000000n);
    expect(rules.bidTiers[0].below).toBe(1000000000n);
    expect(rules.bidTiers[0].increment).toBe(50000000n);
    expect(rules.aboveLastTierIncrement).toBe(200000000n);
    expect(rules.minimumSquadSize).toBe(18);
    expect(rules.maximumSquadSize).toBe(25);
    expect(rules.maximumOverseasPlayers).toBe(8);
  });

  it('freezes the complete normalized contract', () => {
    const rules = normalizeSharedAuctionRules(valid);

    expect(Object.isFrozen(rules)).toBe(true);
    expect(Object.isFrozen(rules.bidTiers)).toBe(true);
    expect(Object.isFrozen(rules.bidTiers[0])).toBe(true);
  });

  it('supports absent optional restrictions', () => {
    const rules = normalizeSharedAuctionRules({
      ...valid,
      maximumSquadSize: null,
      maximumOverseasPlayers: null,
    });

    expect(rules.maximumSquadSize).toBeNull();
    expect(rules.maximumOverseasPlayers).toBeNull();
  });

  it.each([
    { currency: '' },
    { teamPurse: '0.00' },
    { minimumSquadSize: -1 },
    { minimumSquadSize: 18.5 },
    { maximumSquadSize: 17 },
    { maximumOverseasPlayers: 26 },
    { maximumOverseasPlayers: -1 },
    { bidIncrements: null },
    { bidIncrements: { mode: 'UNKNOWN' } },
  ])('rejects invalid rules: %j', overrides => {
    expect(() => normalizeSharedAuctionRules({
      ...valid, ...overrides,
    })).toThrow(/Invalid shared auction rule/);
  });

  it.each([
    [],
    [{ below: 100, increment: 0 }],
    [{ below: 100, increment: -1 }],
    [{ below: 100, increment: 1.5 }],
    [
      { below: 100, increment: 10 },
      { below: 100, increment: 20 },
    ],
    [
      { below: 200, increment: 10 },
      { below: 100, increment: 20 },
    ],
  ].map(tiers => ({ tiers })))(
    'rejects invalid tier schedule: $tiers',
    ({ tiers }) => {
    expect(() => normalizeSharedAuctionRules({
      ...valid,
      bidIncrements: {
        ...valid.bidIncrements,
        tiers,
      },
    })).toThrow(/Invalid shared auction rule/);
  });

  it('rejects unsupported above-last-tier mode', () => {
    expect(() => normalizeSharedAuctionRules({
      ...valid,
      bidIncrements: {
        ...valid.bidIncrements,
        aboveLastTier: {
          mode: 'UNKNOWN',
          increment: 10,
        },
      },
    })).toThrow(/Invalid shared auction rule/);
  });

  it.each([
    '1.001', '01.00', '-1.00', '1e5',
    '10000000000.00', 100, null,
  ])('rejects invalid monetary value: %j', value => {
    expect(() => exactAuctionMoney(value)).toThrow();
  });

  it('preserves cents without floating point arithmetic', () => {
    expect(exactAuctionMoney('0.01')).toBe(1n);
    expect(exactAuctionMoney('9999999999.99'))
      .toBe(999999999999n);
  });
});
