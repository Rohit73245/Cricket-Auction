import { describe, expect, it } from 'vitest';
import {
  buildOfficialRetentionInitializationPlan,
  type OfficialRetentionPlayerSource,
  type OfficialRetentionTeamSource,
} from './official-retention-initialization-plan.js';

function team(
  teamCode: string,
  spent: string,
  remaining: string,
  retained: number,
  overseas: number,
): OfficialRetentionTeamSource {
  return {
    datasetId: 'dataset',
    teamCode,
    teamName: `Team ${teamCode}`,
    officialTotalSpent: spent,
    officialRemainingPurse: remaining,
    officialRetainedCount: retained,
    officialOverseasCount: overseas,
  };
}

function player(
  playerId: string,
  teamCode: string | null,
  deduction: string | null,
  overseas = false,
  listed = false,
): OfficialRetentionPlayerSource {
  return {
    datasetId: 'dataset',
    playerId,
    officialRetainedTeamCode: teamCode,
    officialSalary: teamCode ? '5.00' : null,
    officialRetentionDeduction: deduction,
    isOverseas: overseas,
    isOfficialAuctionListed: listed,
    basePrice: listed ? '2.00' : null,
  };
}

function fixture() {
  return {
    datasetId: 'dataset',
    teamPurse: '100.00',
    maximumSquadSize: 25,
    selectedTeamCodes: ['A', 'B'],
    datasetTeams: [
      team('A', '40.00', '60.00', 2, 1),
      team('B', '10.00', '90.00', 1, 0),
      team('C', '20.00', '80.00', 1, 0),
    ],
    datasetPlayers: [
      player('a1', 'A', '20.00', true),
      player('a2', 'A', '20.00'),
      player('b1', 'B', '10.00'),
      player('c1', 'C', '20.00', false, true),
      player('listed', null, null, false, true),
      player('unlisted', null, null),
    ],
  };
}

describe('official retention initialization plan', () => {
  it('preserves official purses and distinct salaries and deductions', () => {
    const plan = buildOfficialRetentionInitializationPlan(fixture());

    expect(plan.teams[0]).toMatchObject({
      totalPurse: '100.00',
      remainingPurse: '60.00',
      retentionDeduction: '40.00',
    });

    expect(plan.retainedPlayers).toHaveLength(3);

    expect(plan.retainedPlayers[0]).toMatchObject({
      playerId: 'a1',
      salary: '5.00',
      retentionDeduction: '20.00',
    });
  });

  it('excludes nonparticipating retained and unlisted players', () => {
    const plan = buildOfficialRetentionInitializationPlan(fixture());

    expect(plan.auctionPlayerIds).toEqual(['listed']);
    expect(plan.retainedPlayers.map(p => p.playerId))
      .toEqual(['a1', 'a2', 'b1']);
  });

  it('excludes officially retained players even if listed', () => {
    const input = fixture();

    input.datasetPlayers[0] =
      player('a1', 'A', '20.00', true, true);

    expect(
      buildOfficialRetentionInitializationPlan(input).auctionPlayerIds,
    ).toEqual(['listed']);
  });

  it('does not impose a six-player cap on official retentions', () => {
    const input = fixture();

    input.datasetTeams[0] =
      team('A', '7.00', '93.00', 7, 0);

    input.datasetPlayers = [
      ...input.datasetPlayers.filter(
        p => p.officialRetainedTeamCode !== 'A',
      ),
      ...Array.from(
        { length: 7 },
        (_, i) => player(`retained-${i}`, 'A', '1.00'),
      ),
    ];

    const plan = buildOfficialRetentionInitializationPlan(input);

    expect(
      plan.retainedPlayers.filter(p => p.teamCode === 'A'),
    ).toHaveLength(7);
  });

  it('rejects a cross-dataset player', () => {
    const input = fixture();

    input.datasetPlayers[0] = {
      ...input.datasetPlayers[0],
      datasetId: 'other',
    };

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/dataset player/);
  });

  it('rejects duplicate players', () => {
    const input = fixture();
    input.datasetPlayers.push(input.datasetPlayers[0]);

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/duplicate dataset player/);
  });

  it.each([
    ['A'],
    ['A', 'A'],
    ['A', 'UNKNOWN'],
  ])('rejects invalid participating teams: %j', (...args) => {
    const input = fixture();
    input.selectedTeamCodes = args;

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/participating teams/);
  });

  it('rejects conflicting official remaining purse', () => {
    const input = fixture();

    input.datasetTeams[0] =
      team('A', '40.00', '59.99', 2, 1);

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/purse reconciliation/);
  });

  it('rejects mismatched retention deductions', () => {
    const input = fixture();

    input.datasetPlayers[0] =
      player('a1', 'A', '19.99', true);

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/deduction mismatch/);
  });

  it('rejects mismatched retained inventory', () => {
    const input = fixture();

    input.datasetTeams[0] =
      team('A', '40.00', '60.00', 3, 1);

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/retained inventory/);
  });

  it('rejects mismatched overseas inventory', () => {
    const input = fixture();

    input.datasetTeams[0] =
      team('A', '40.00', '60.00', 2, 0);

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/overseas inventory/);
  });

  it('enforces the actual maximum squad size', () => {
    const input = fixture();
    input.maximumSquadSize = 1;

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/retained inventory/);
  });

  it('rejects a missing official auction base price', () => {
    const input = fixture();

    input.datasetPlayers[4] = {
      ...input.datasetPlayers[4],
      basePrice: null,
    };

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/monetary value/);
  });

  it('rejects noncanonical official salary', () => {
    const input = fixture();

    input.datasetPlayers[0] = {
      ...input.datasetPlayers[0],
      officialSalary: '5.0',
    };

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/monetary value/);
  });

  it('rejects an unknown retained team', () => {
    const input = fixture();

    input.datasetPlayers[0] =
      player('a1', 'UNKNOWN', '20.00');

    expect(() => buildOfficialRetentionInitializationPlan(input))
      .toThrow(/unknown official retained team/);
  });
});
