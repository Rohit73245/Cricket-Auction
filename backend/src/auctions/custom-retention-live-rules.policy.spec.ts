import { describe, expect, it } from 'vitest';

import {
  calculateCustomRetentionNextBid,
  normalizeCustomRetentionBidIncrements,
  toSharedAuctionRulesForCustomRetention,
  validateCustomRetentionLiveRuleSettings,
} from './custom-retention-live-rules.policy.js';

import { calculateExactNextBid } from './shared-auction-rules.js';

describe('Custom Retention live rules policy', () => {
  it('normalizes and computes FIXED bid increments', () => {
    const config = normalizeCustomRetentionBidIncrements({
      mode: 'FIXED',
      increment: '500000.00',
    });

    expect(config).toEqual({
      mode: 'FIXED',
      increment: '500000.00',
    });

    expect(calculateCustomRetentionNextBid(config, 200000000n, null)).toBe(200000000n);
    expect(calculateCustomRetentionNextBid(config, 200000000n, 200000000n)).toBe(250000000n);
    expect(calculateCustomRetentionNextBid(config, 200000000n, 1000000000n)).toBe(1050000000n);

    const shared = toSharedAuctionRulesForCustomRetention({
      currency: 'INR',
      teamPurse: 10000000000n,
      minimumSquadSize: 11,
      maximumSquadSize: 20,
      bidIncrements: config,
    });
    expect(shared.maximumOverseasPlayers).toBeNull();
    expect(shared.bidTiers).toEqual([]);
    expect(calculateExactNextBid(shared, 200000000n, 200000000n)).toBe(250000000n);
  });

  it('normalizes and computes TIERED bid increments', () => {
    const config = normalizeCustomRetentionBidIncrements({
      mode: 'TIERED',
      tiers: [
        { below: '10000000.00', increment: '500000.00' },
        { below: '50000000.00', increment: '2000000.00' },
      ],
      aboveLastTier: { mode: 'FIXED', increment: '5000000.00' },
    });

    expect(calculateCustomRetentionNextBid(config, 200000000n, null)).toBe(200000000n);
    expect(calculateCustomRetentionNextBid(config, 200000000n, 500000000n)).toBe(550000000n);
    expect(calculateCustomRetentionNextBid(config, 200000000n, 1000000000n)).toBe(1200000000n);
    expect(calculateCustomRetentionNextBid(config, 200000000n, 5000000000n)).toBe(5500000000n);

    const shared = toSharedAuctionRulesForCustomRetention({
      currency: 'USD',
      teamPurse: 10000000000n,
      minimumSquadSize: 15,
      maximumSquadSize: 25,
      bidIncrements: config,
    });
    expect(shared.maximumOverseasPlayers).toBeNull();
    expect(calculateExactNextBid(shared, 200000000n, 500000000n)).toBe(550000000n);
    expect(calculateExactNextBid(shared, 200000000n, 1000000000n)).toBe(1200000000n);
    expect(calculateExactNextBid(shared, 200000000n, 5000000000n)).toBe(5500000000n);
  });

  it('rejects non-increasing tier thresholds, empty tiers, invalid modes, and extra fields', () => {
    expect(() =>
      normalizeCustomRetentionBidIncrements({ mode: 'FIXED_EXACT', tiers: [] }),
    ).toThrow(/unsupported bidIncrements mode/);

    expect(() =>
      normalizeCustomRetentionBidIncrements({
        mode: 'FIXED',
        increment: '0.00',
      }),
    ).toThrow(/fixed increment/);

    expect(() =>
      normalizeCustomRetentionBidIncrements({
        mode: 'FIXED',
        increment: '5.00',
        extra: true,
      }),
    ).toThrow(/unexpected/);

    expect(() =>
      normalizeCustomRetentionBidIncrements({
        mode: 'TIERED',
        tiers: [],
        aboveLastTier: { mode: 'FIXED', increment: '1.00' },
      }),
    ).toThrow(/bid tiers/);

    expect(() =>
      normalizeCustomRetentionBidIncrements({
        mode: 'TIERED',
        tiers: [
          { below: '20.00', increment: '1.00' },
          { below: '20.00', increment: '2.00' },
        ],
        aboveLastTier: { mode: 'FIXED', increment: '5.00' },
      }),
    ).toThrow(/strictly increasing/);
  });

  it('validates squad limits and enforces no overseas restriction', () => {
    const valid = validateCustomRetentionLiveRuleSettings({
      minimumSquadSize: 12,
      maximumSquadSize: 22,
      maximumOverseasPlayers: null,
      bidIncrements: { mode: 'FIXED', increment: '100.00' },
    });
    expect(valid.maximumOverseasPlayers).toBeNull();

    expect(() =>
      validateCustomRetentionLiveRuleSettings({
        minimumSquadSize: 23,
        maximumSquadSize: 22,
        bidIncrements: { mode: 'FIXED', increment: '100.00' },
      }),
    ).toThrow(/minimumSquadSize/);

    expect(() =>
      validateCustomRetentionLiveRuleSettings({
        minimumSquadSize: 10,
        maximumSquadSize: 22,
        maximumOverseasPlayers: 8,
        bidIncrements: { mode: 'FIXED', increment: '100.00' },
      }),
    ).toThrow(/overseas restriction/);
  });
});
