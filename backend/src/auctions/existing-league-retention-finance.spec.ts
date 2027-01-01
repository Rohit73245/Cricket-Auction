import { describe, expect, it } from 'vitest';

import {
  calculateExistingLeagueRetentionFinance as calculate,
  IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE as policy,
  parseAggregateRetentionPolicy,
  type ExistingLeagueRetentionFinanceInput,
} from './existing-league-retention-finance.js';

function crore(value: number): string {
  return `${BigInt(value) * 10000000n}.00`;
}

function input(
  capped: number[],
  uncapped: number[] = [],
  purse = 125,
  season = '2026',
): ExistingLeagueRetentionFinanceInput {
  return {
    policy,
    rulebook: {
      leagueCode: 'IPL',
      currency: 'INR',
      season,
      startingPurse: crore(purse),
    },
    retentions: [
      ...capped.map((salary, index) => ({
        playerId: `c${index}`,
        classification: 'CAPPED' as const,
        salary: crore(salary),
      })),
      ...uncapped.map((salary, index) => ({
        playerId: `u${index}`,
        classification: 'INDIAN_UNCAPPED' as const,
        salary: crore(salary),
      })),
    ],
  };
}

describe('Existing League aggregate retention finance', () => {
  it('preserves the full purse without retentions', () => {
    const result = calculate(input([]));
    expect(result.remainingPurse).toBe(crore(125));
    expect(result.remainingRtmEntitlement).toBe(6);
  });

  it('applies the aggregate minimum for three capped players', () => {
    const result = calculate(input([20, 12, 8]));
    expect(result.actualDeduction).toBe(crore(43));
    expect(result.teamLevelAdjustment).toBe(crore(3));
  });

  it('deducts actual salaries above the aggregate minimum', () => {
    expect(calculate(input([22, 15, 13])).actualDeduction)
      .toBe(crore(50));
  });

  it('deducts 75 crore for five capped players paid 60 crore', () => {
    expect(calculate(input([12, 12, 12, 12, 12])).actualDeduction)
      .toBe(crore(75));
  });

  it('deducts 79 crore for five capped and one uncapped player', () => {
    const result = calculate(input([12, 12, 12, 10, 10], [4]));
    expect(result.actualDeduction).toBe(crore(79));
    expect(result.remainingPurse).toBe(crore(46));
    expect(result.remainingRtmEntitlement).toBe(0);
  });

  it('supports aggregate salaries above mixed minimum deductions', () => {
    const result = calculate(input([20, 18, 16, 14, 12], [5]));
    expect(result.actualDeduction).toBe(crore(85));
    expect(result.remainingPurse).toBe(crore(40));
  });

  it('uses 69 crore for four capped and two uncapped players', () => {
    expect(calculate(input([10, 10, 10, 10], [4, 4])).minimumDeduction)
      .toBe(crore(69));
  });

  it('uses the supplied season-specific starting purse', () => {
    const result = calculate(input([18], [], 130, '2027'));
    expect(result.season).toBe('2027');
    expect(result.remainingPurse).toBe(crore(112));
  });

  it('supports uncapped-only retention selections', () => {
    const result = calculate(input([], [3, 3]));
    expect(result.actualDeduction).toBe(crore(8));
    expect(result.remainingRtmEntitlement).toBe(4);
  });

  it('preserves exact fractional monetary precision', () => {
    const original = input([18]);

    const result = calculate({
      ...original,
      retentions: [{
        ...original.retentions[0],
        salary: '180000000.01',
      }],
    });

    expect(result.actualDeduction).toBe('180000000.01');
    expect(result.remainingPurse).toBe('1069999999.99');
  });

  it('rejects six capped players', () => {
    expect(() => calculate(input([1, 1, 1, 1, 1, 1])))
      .toThrow(/limits/);
  });

  it('rejects three uncapped players', () => {
    expect(() => calculate(input([], [1, 1, 1])))
      .toThrow(/limits/);
  });

  it('rejects seven combined retentions', () => {
    expect(() => calculate(input([1, 1, 1, 1, 1], [1, 1])))
      .toThrow(/limits/);
  });

  it('rejects duplicate retained players', () => {
    const original = input([18]);

    expect(() => calculate({
      ...original,
      retentions: [
        original.retentions[0],
        original.retentions[0],
      ],
    })).toThrow(/duplicate/);
  });

  it('rejects zero retention salary', () => {
    expect(() => calculate(input([0]))).toThrow(/salary/);
  });

  it('rejects deductions beyond the available purse', () => {
    expect(() => calculate(input([130]))).toThrow(/insufficient purse/);
  });

  it('rejects application to another league', () => {
    const original = input([18]);

    expect(() => calculate({
      ...original,
      rulebook: {
        ...original.rulebook,
        leagueCode: 'OTHER_LEAGUE',
      },
    })).toThrow(/rulebook/);
  });

  it('rejects unapproved changes to policy slabs', () => {
    expect(() => parseAggregateRetentionPolicy({
      ...policy,
      uncappedSlab: '10000000.00',
    })).toThrow(/policy/);
  });

  it('rejects malformed money', () => {
    const original = input([18]);

    expect(() => calculate({
      ...original,
      rulebook: {
        ...original.rulebook,
        startingPurse: 'NaN',
      },
    })).toThrow(/starting purse/);
  });

  it('does not expose mutable policy or finance results', () => {
    expect(Object.isFrozen(calculate(input([18])))).toBe(true);
    expect(Object.isFrozen(policy)).toBe(true);
    expect(Object.isFrozen(policy.cappedSlabs)).toBe(true);
  });
});
