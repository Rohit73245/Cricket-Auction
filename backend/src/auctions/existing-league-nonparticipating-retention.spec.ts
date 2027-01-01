import {
  prepareExistingLeagueRetentionFinancePlan as prepareFinance,
  IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE as financePolicy,
  type ExistingLeagueRetentionFinancePlanInput,
} from './existing-league-retention-finance.js';

import { describe, expect, it } from 'vitest';

import {
  buildExistingLeagueRetentionEligibility as build,
  type ExistingLeagueRetentionEligibilityInput,
} from './existing-league-retention-eligibility.js';

import type {
  FreshSquadPoolDatasetPlayer,
} from './fresh-squad-player-pool.policy.js';

const datasetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const teams = ['A', 'B', 'C'].map(teamCode => ({
  datasetId,
  teamCode,
  teamName: `Team ${teamCode}`,
}));

function player(
  index: number,
  overrides: Partial<FreshSquadPoolDatasetPlayer> = {},
): FreshSquadPoolDatasetPlayer {
  return {
    datasetId,
    playerId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    playerName: `Synthetic Player ${index}`,
    classification: 'CAPPED',
    isOverseas: false,
    isIndianUncapped: false,
    historicalTeamCode: 'C',
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: false,
    isEligibleReleasedPlayer: true,
    basePrice: null,
    priceSource: null,
    officialSerial: null,
    officialSetNumber: null,
    officialSetCode: null,
    ...overrides,
  };
}

function input(
  players: FreshSquadPoolDatasetPlayer[],
): ExistingLeagueRetentionEligibilityInput {
  return {
    datasetId,
    datasetTeams: teams,
    datasetPlayers: players,
    participatingTeamCodes: ['A', 'B'],
    maximumSquadSize: 25,
    retentions: [],
  };
}

describe('Nonparticipating official previous teams', () => {
  it('releases every eligible player without RTM rights', () => {
    const result = build(input([player(1), player(2)]));

    expect(result.releasedByNonParticipatingTeams).toHaveLength(2);
    expect(result.pendingNonParticipatingCandidates).toEqual([]);

    expect(result.releasedByNonParticipatingTeams.every(
      item => item.rtmEligibleFormerTeamCode === null,
    )).toBe(true);
  });

  it('preserves the official auction price', () => {
    const result = build(input([player(1, {
      isOfficialAuctionListed: true,
      basePrice: '1000000.00',
      priceSource: 'OFFICIAL',
    })]));

    expect(result.releasedByNonParticipatingTeams[0])
      .toMatchObject({
        basePrice: '1000000.00',
        priceSource: 'OFFICIAL',
        formerTeamCode: 'C',
      });
  });

  it('applies the approved capped and uncapped fallback prices', () => {
    const result = build(input([
      player(1),
      player(2, {
        classification: 'UNCAPPED',
        isIndianUncapped: true,
      }),
    ]));

    expect(result.releasedByNonParticipatingTeams.map(
      item => item.basePrice,
    )).toEqual(['20000000.00', '5000000.00']);
  });

  it('does not introduce ineligible historical players', () => {
    const result = build(input([player(1, {
      isEligibleReleasedPlayer: false,
    })]));

    expect(result.releasedByNonParticipatingTeams).toEqual([]);
  });

  it('rejects retention by a nonparticipating former team', () => {
    const previous = player(1);

    expect(() => build({
      ...input([previous]),
      retentions: [{
        playerKey: previous.playerId,
        teamCode: 'C',
      }],
    })).toThrow();
  });

  it('keeps participating former-team RTM rights separate', () => {
    const result = build(input([
      player(1, { historicalTeamCode: 'A' }),
      player(2),
    ]));

    expect(result.releasedByParticipatingTeams[0]
      .rtmEligibleFormerTeamCode).toBe('A');

    expect(result.releasedByNonParticipatingTeams[0]
      .rtmEligibleFormerTeamCode).toBeNull();
  });

  it('preserves eligible officially retained inventory for custom release', () => {
    const result = build(input([player(1, {
      officialRetainedTeamCode: 'C',
      isEligibleReleasedPlayer: false,
    })]));

    expect(result.releasedByNonParticipatingTeams).toHaveLength(1);
  });

  it('does not invent historical ownership for unresolved candidates', () => {
    const previous = player(1, { historicalTeamCode: null });

    const result = build(input([previous]));

    expect(result.pendingNonParticipatingCandidates)
      .toEqual([previous.playerId]);

    expect(result.releasedByNonParticipatingTeams).toEqual([]);
  });
});


function financeFixture(): ExistingLeagueRetentionFinancePlanInput {
  const first = player(11, { historicalTeamCode: 'A' });
  const second = player(12, { historicalTeamCode: 'A' });
  const nonparticipating = player(13);

  return {
    policy: financePolicy,
    rulebook: {
      leagueCode: 'IPL',
      season: '2026',
      currency: 'INR',
      startingPurse: '1250000000.00',
    },
    eligibility: {
      ...input([first, second, nonparticipating]),
      retentions: [
        { playerKey: first.playerId, teamCode: 'A' },
        { playerKey: second.playerId, teamCode: 'A' },
      ],
    },
    salaries: [
      {
        playerId: first.playerId,
        teamCode: 'A',
        salary: '100000000.00',
      },
      {
        playerId: second.playerId,
        teamCode: 'A',
        salary: '120000000.00',
      },
    ],
  };
}

describe('Verified retention salary and team finance binding', () => {
  it('binds salaries to verified selections and includes empty teams', () => {
    const result = prepareFinance(financeFixture());

    expect(result.teamPlans).toHaveLength(2);
    expect(result.teamPlans[0].teamCode).toBe('A');

    expect(result.teamPlans[0].finance.actualDeduction)
      .toBe('320000000.00');

    expect(result.teamPlans[0].finance.remainingPurse)
      .toBe('930000000.00');

    expect(result.teamPlans[1].finance.remainingPurse)
      .toBe('1250000000.00');

    expect(result.eligibility.releasedByNonParticipatingTeams)
      .toHaveLength(1);
  });

  it('preserves every team purse when there are no retentions', () => {
    const fixture = financeFixture();

    const result = prepareFinance({
      ...fixture,
      eligibility: {
        ...fixture.eligibility,
        retentions: [],
      },
      salaries: [],
    });

    expect(result.teamPlans.every(
      team => team.finance.remainingPurse === '1250000000.00',
    )).toBe(true);

    expect(result.teamPlans.every(
      team => team.finance.remainingRtmEntitlement === 6,
    )).toBe(true);
  });

  it('rejects missing salary selections', () => {
    const fixture = financeFixture();

    expect(() => prepareFinance({
      ...fixture,
      salaries: [fixture.salaries[0]],
    })).toThrow(/coverage/);
  });

  it('rejects duplicate salary entries', () => {
    const fixture = financeFixture();

    expect(() => prepareFinance({
      ...fixture,
      salaries: [
        fixture.salaries[0],
        fixture.salaries[0],
      ],
    })).toThrow(/duplicate/);
  });

  it('rejects salary assignments to unknown players', () => {
    const fixture = financeFixture();

    expect(() => prepareFinance({
      ...fixture,
      salaries: [
        { ...fixture.salaries[0], playerId: 'unknown' },
        fixture.salaries[1],
      ],
    })).toThrow(/mismatch/);
  });

  it('rejects salary assignments by another team', () => {
    const fixture = financeFixture();

    expect(() => prepareFinance({
      ...fixture,
      salaries: [
        { ...fixture.salaries[0], teamCode: 'B' },
        fixture.salaries[1],
      ],
    })).toThrow(/mismatch/);
  });

  it('derives uncapped classification from the verified dataset', () => {
    const fixture = financeFixture();

    const uncapped = player(21, {
      historicalTeamCode: 'A',
      classification: 'UNCAPPED',
      isIndianUncapped: true,
    });

    const result = prepareFinance({
      ...fixture,
      eligibility: {
        ...input([uncapped]),
        retentions: [{
          playerKey: uncapped.playerId,
          teamCode: 'A',
        }],
      },
      salaries: [{
        playerId: uncapped.playerId,
        teamCode: 'A',
        salary: '30000000.00',
      }],
    });

    expect(result.teamPlans[0].finance.actualDeduction)
      .toBe('40000000.00');

    expect(result.teamPlans[0].finance.uncappedRetentions).toBe(1);
  });

  it('blocks initialization plans with unresolved candidate ownership', () => {
    const fixture = financeFixture();

    expect(() => prepareFinance({
      ...fixture,
      eligibility: {
        ...input([player(22, { historicalTeamCode: null })]),
        retentions: [],
      },
      salaries: [],
    })).toThrow(/unresolved candidate/);
  });

  it('rejects unaffordable retention plans', () => {
    const fixture = financeFixture();

    expect(() => prepareFinance({
      ...fixture,
      salaries: [
        { ...fixture.salaries[0], salary: '1260000000.00' },
        fixture.salaries[1],
      ],
    })).toThrow(/insufficient purse/);
  });

  it('does not offset aggregate deductions across different teams', () => {
    const fixture = financeFixture();

    const first = player(31, { historicalTeamCode: 'A' });
    const second = player(32, { historicalTeamCode: 'B' });

    const result = prepareFinance({
      ...fixture,
      eligibility: {
        ...input([first, second]),
        retentions: [
          { playerKey: first.playerId, teamCode: 'A' },
          { playerKey: second.playerId, teamCode: 'B' },
        ],
      },
      salaries: [
        {
          playerId: first.playerId,
          teamCode: 'A',
          salary: '100000000.00',
        },
        {
          playerId: second.playerId,
          teamCode: 'B',
          salary: '200000000.00',
        },
      ],
    });

    expect(result.teamPlans.map(
      team => team.finance.actualDeduction,
    )).toEqual(['180000000.00', '200000000.00']);
  });
});
