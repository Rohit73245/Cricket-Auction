import { describe, expect, it } from 'vitest';

import {
  prepareFullyCustomisedRetentionDraft,
} from './fully-customised-retention-draft.js';

import {
  calculateFullyCustomisedRetentionFinance,
  type CustomRetentionFinanceInput,
} from './fully-customised-retention-finance.js';

function fixture(
  overrides: Partial<CustomRetentionFinanceInput> = {},
) {
  const draft = prepareFullyCustomisedRetentionDraft({
    auctionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    currency: 'INR',
    teamPurse: '100000.00',
    teams: [
      { teamCode: 'A', teamName: 'Team A' },
      { teamCode: 'B', teamName: 'Team B' },
      { teamCode: 'C', teamName: 'Team C' },
    ],
    previousPlayers: [
      {
        playerId: 'P1',
        name: 'Synthetic A1',
        role: 'BATTER',
        previousTeam: 'A',
        basePrice: '100.00',
        previousPrice: '900.00',
      },
      {
        playerId: 'P2',
        name: 'Synthetic A2',
        role: 'BOWLER',
        previousTeam: 'A',
        basePrice: '50.00',
        previousPrice: '500.00',
      },
      {
        playerId: 'P3',
        name: 'Synthetic B1',
        role: 'BATTER',
        previousTeam: 'B',
        basePrice: '100.00',
        previousPrice: '700.00',
      },
      {
        playerId: 'P4',
        name: 'Synthetic C1',
        role: 'BOWLER',
        previousTeam: 'C',
        basePrice: '75.00',
        previousPrice: '600.00',
      },
    ],
  });

  const a1 = draft.previousPlayers.find(
    p => p.sourcePlayerId === 'P1',
  )!;

  const a2 = draft.previousPlayers.find(
    p => p.sourcePlayerId === 'P2',
  )!;

  const b1 = draft.previousPlayers.find(
    p => p.sourcePlayerId === 'P3',
  )!;

  const c1 = draft.previousPlayers.find(
    p => p.sourcePlayerId === 'P4',
  )!;

  const input: CustomRetentionFinanceInput = {
    draft,
    participatingTeamCodes: ['A', 'B', 'C'],
    maximumSquadSize: 20,
    maximumRetentionSlots: 4,
    minimumRetentionPrice: '100.00',
    rtmEnabled: true,
    retentions: [
      {
        playerKey: a1.draftPlayerKey,
        teamCode: 'A',
        retentionPrice: '1234.56',
      },
    ],
    ...overrides,
  };

  return { input, a1, a2, b1, c1 };
}

describe('Fully Customised retention financial plan', () => {
  it('deducts owner-entered price exactly', () => {
    const f = fixture();
    const result = calculateFullyCustomisedRetentionFinance(f.input);

    expect(result.teams[0]).toMatchObject({
      retentionDeduction: '1234.56',
      remainingPurse: '98765.44',
      retainedCount: 1,
      rtmEntitlementIfFinalized: 3,
    });
  });

  it('preserves previous purchase price as reference only', () => {
    const f = fixture();
    const result = calculateFullyCustomisedRetentionFinance(f.input);

    expect(result.teams[0].retainedPlayers[0]).toMatchObject({
      previousPrice: '900.00',
      salary: '1234.56',
      purseDeduction: '1234.56',
    });
  });

  it('preserves full purse for other teams', () => {
    const result = calculateFullyCustomisedRetentionFinance(
      fixture().input,
    );

    expect(result.teams[1].remainingPurse).toBe('100000.00');
    expect(result.teams[2].retentionDeduction).toBe('0.00');
  });

  it('rejects prices below the host minimum', () => {
    const f = fixture();

    expect(() => calculateFullyCustomisedRetentionFinance({
      ...f.input,
      retentions: [{
        playerKey: f.a1.draftPlayerKey,
        teamCode: 'A',
        retentionPrice: '99.99',
      }],
    })).toThrow(/host minimum/);
  });

  it('accepts the exact configured minimum', () => {
    const f = fixture();

    const result = calculateFullyCustomisedRetentionFinance({
      ...f.input,
      retentions: [{
        playerKey: f.a1.draftPlayerKey,
        teamCode: 'A',
        retentionPrice: '100.00',
      }],
    });

    expect(result.teams[0].remainingPurse).toBe('99900.00');
  });

  it('rejects a retention costing more than the purse', () => {
    const f = fixture();

    expect(() => calculateFullyCustomisedRetentionFinance({
      ...f.input,
      retentions: [{
        playerKey: f.a1.draftPlayerKey,
        teamCode: 'A',
        retentionPrice: '100000.01',
      }],
    })).toThrow(/insufficient team purse/);
  });

  it('rejects cumulative retention overspending', () => {
    const f = fixture();

    expect(() => calculateFullyCustomisedRetentionFinance({
      ...f.input,
      retentions: [
        {
          playerKey: f.a1.draftPlayerKey,
          teamCode: 'A',
          retentionPrice: '60000.00',
        },
        {
          playerKey: f.a2.draftPlayerKey,
          teamCode: 'A',
          retentionPrice: '40000.01',
        },
      ],
    })).toThrow(/insufficient team purse/);
  });

  it('reconciles retained and available previous players', () => {
    const f = fixture();
    const result = calculateFullyCustomisedRetentionFinance(f.input);

    expect(result.availablePreviousPlayers).toHaveLength(3);

    expect(result.availablePreviousPlayers.some(
      p => p.playerKey === f.a1.draftPlayerKey,
    )).toBe(false);
  });

  it('moves removed-team previous players to the available pool', () => {
    const f = fixture({
      participatingTeamCodes: ['A', 'B'],
    });

    const result = calculateFullyCustomisedRetentionFinance(f.input);

    expect(result.teams).toHaveLength(2);

    expect(result.availablePreviousPlayers.find(
      p => p.playerKey === f.c1.draftPlayerKey,
    )).toMatchObject({
      formerTeamParticipating: false,
      rtmEligibleFormerTeamCode: null,
      basePrice: '75.00',
    });
  });

  it('preserves former participating team RTM eligibility', () => {
    const f = fixture();
    const result = calculateFullyCustomisedRetentionFinance(f.input);

    expect(result.availablePreviousPlayers.find(
      p => p.playerKey === f.a2.draftPlayerKey,
    )).toMatchObject({
      formerTeamParticipating: true,
      rtmEligibleFormerTeamCode: 'A',
    });
  });

  it('disables all custom RTM entitlement when switched off', () => {
    const result = calculateFullyCustomisedRetentionFinance(
      fixture({ rtmEnabled: false }).input,
    );

    expect(result.teams.every(
      t => t.rtmEntitlementIfFinalized === 0,
    )).toBe(true);

    expect(result.availablePreviousPlayers.every(
      p => p.rtmEligibleFormerTeamCode === null,
    )).toBe(true);
  });

  it('rejects retention by another team', () => {
    const f = fixture();

    expect(() => calculateFullyCustomisedRetentionFinance({
      ...f.input,
      retentions: [{
        playerKey: f.b1.draftPlayerKey,
        teamCode: 'A',
        retentionPrice: '500.00',
      }],
    })).toThrow(/previous team mismatch/);
  });

  it('rejects retention by a removed team', () => {
    const f = fixture({
      participatingTeamCodes: ['A', 'B'],
    });

    expect(() => calculateFullyCustomisedRetentionFinance({
      ...f.input,
      retentions: [{
        playerKey: f.c1.draftPlayerKey,
        teamCode: 'C',
        retentionPrice: '500.00',
      }],
    })).toThrow();
  });

  it('rejects invalid exact monetary values', () => {
    expect(() => calculateFullyCustomisedRetentionFinance(
      fixture({ minimumRetentionPrice: '100.001' }).input,
    )).toThrow();
  });

  it('rejects unknown participating teams', () => {
    expect(() => calculateFullyCustomisedRetentionFinance(
      fixture({ participatingTeamCodes: ['A', 'UNKNOWN'] }).input,
    )).toThrow(/unknown participating team/);
  });

  it('returns all previous players when there are no retentions', () => {
    const result = calculateFullyCustomisedRetentionFinance(
      fixture({ retentions: [] }).input,
    );

    expect(result.availablePreviousPlayers).toHaveLength(4);

    expect(result.teams.every(
      t => t.remainingPurse === '100000.00',
    )).toBe(true);
  });
});
