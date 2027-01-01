import { describe, expect, it } from 'vitest';

import {
  buildExistingLeagueCustomRetentionDraftPlan as build,
  type ExistingLeagueCustomRetentionDraftPlanInput,
} from './existing-league-custom-retention-initialization-plan.js';

import {
  IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE,
} from './existing-league-retention-finance.js';

import type {
  BoundQueueDatasetPlayer,
} from './fresh-squad-queue-input.policy.js';

const datasetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const teams = ['A', 'B', 'C'].map(teamCode => ({
  datasetId,
  teamCode,
  teamName: `Team ${teamCode}`,
}));

function player(
  index: number,
  overrides: Partial<BoundQueueDatasetPlayer> = {},
): BoundQueueDatasetPlayer {
  return {
    datasetId,
    playerId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    playerName: `Synthetic Player ${index}`,
    classification: 'CAPPED',
    role: 'BATTER',
    sourceEvidence: {},
    isOverseas: false,
    isIndianUncapped: false,
    historicalTeamCode: 'A',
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

function fixture(): ExistingLeagueCustomRetentionDraftPlanInput {
  const retained = player(1);
  const released = player(2, {
    historicalTeamCode: 'C',
  });
  const listed = player(3, {
    historicalTeamCode: 'B',
    isOfficialAuctionListed: true,
    basePrice: '1000000.00',
    priceSource: 'OFFICIAL',
    officialSerial: 1,
    officialSetNumber: 1,
    officialSetCode: 'BA1',
  });

  const uncapped = player(4, {
    classification: 'UNCAPPED',
    isIndianUncapped: true,
    officialRetainedTeamCode: 'A',
  });

  return {
    policy: IPL_2025_CUSTOM_RETENTION_POLICY_CANDIDATE,
    rulebook: {
      leagueCode: 'IPL',
      currency: 'INR',
      season: '2026',
      startingPurse: '1250000000.00',
    },
    eligibility: {
      datasetId,
      datasetTeams: teams,
      datasetPlayers: [
        retained, released, listed, uncapped,
      ],
      participatingTeamCodes: ['A', 'B'],
      maximumSquadSize: 25,
      retentions: [{
        playerKey: retained.playerId,
        teamCode: 'A',
      }],
    },
    salaries: [{
      playerId: retained.playerId,
      teamCode: 'A',
      salary: '120000000.00',
    }],
    queueMode: 'ALL_PLAYERS',
    excludedPlayerIds: [],
  };
}

describe('Existing League Custom Retention initialization plan', () => {
  it('reconciles retained salaries and aggregate purse deductions', () => {
    const result = build(fixture());

    expect(result.retainedPlayers).toHaveLength(1);
    expect(result.retainedPlayers[0].salary).toBe('120000000.00');
    expect(result.retainedPlayers[0].purseDeduction).toBe('120000000.00');

    expect(result.teams[0]).toMatchObject({
      totalPurse: '1250000000.00',
      retentionDeduction: '180000000.00',
      teamLevelAdjustment: '60000000.00',
      remainingPurse: '1070000000.00',
    });

    expect(result.teams[1].remainingPurse).toBe('1250000000.00');

    expect(result.queue.playerCount).toBe(3);
  });

  it('preserves approved fallback prices and former-team RTM rights', () => {
    const result = build(fixture());

    expect(result.queue.players.find(
      item => item.playerId === player(2).playerId,
    )).toMatchObject({
      basePrice: '20000000.00',
      rtmEligibleFormerTeamCode: null,
    });

    expect(result.queue.players.find(
      item => item.playerId === player(4).playerId,
    )).toMatchObject({
      basePrice: '5000000.00',
      rtmEligibleFormerTeamCode: 'A',
    });
  });

  it('applies permitted host player exclusions', () => {
    const result = build({
      ...fixture(),
      excludedPlayerIds: [player(2).playerId],
    });

    expect(result.queue.playerCount).toBe(2);
    expect(result.queue.players.some(
      item => item.playerId === player(2).playerId,
    )).toBe(false);
  });

  it('rejects exclusion of a retained player', () => {
    expect(() => build({
      ...fixture(),
      excludedPlayerIds: [player(1).playerId],
    })).toThrow(/exclusion/);
  });

  it('rejects unknown player exclusions', () => {
    expect(() => build({
      ...fixture(),
      excludedPlayerIds: [player(99).playerId],
    })).toThrow();
  });

  it('rejects duplicate player exclusions', () => {
    expect(() => build({
      ...fixture(),
      excludedPlayerIds: [
        player(2).playerId,
        player(2).playerId,
      ],
    })).toThrow();
  });

  it('preserves official auction price and serial', () => {
    const result = build(fixture());

    expect(result.queue.players.find(
      item => item.playerId === player(3).playerId,
    )).toMatchObject({
      officialSerial: 1,
      basePrice: '1000000.00',
      rtmEligibleFormerTeamCode: 'B',
    });
  });

  it('rejects a configuration with an empty auction pool', () => {
    expect(() => build({
      ...fixture(),
      excludedPlayerIds: [
        player(2).playerId,
        player(3).playerId,
        player(4).playerId,
      ],
    })).toThrow(/empty auction pool/);
  });

  it('reuses set-wise planning for verified official and retained rows', () => {
    const result = build({
      ...fixture(),
      queueMode: 'SET_WISE',
      excludedPlayerIds: [player(2).playerId],
    });

    expect(result.queue.playerCount).toBe(2);
    expect(result.queue.players.find(
      item => item.playerId === player(3).playerId,
    )).toMatchObject({
      officialSerial: 1,
      setNumber: 2,
      setCode: 'BA1',
    });
  });

  it('supports additional eligible released players in set-wise mode', () => {
    const result = build({
      ...fixture(),
      queueMode: 'SET_WISE',
    });

    expect(result.queue.playerCount).toBe(3);

    expect(result.queue.players.find(
      item => item.playerId === player(2).playerId,
    )).toMatchObject({
      officialSerial: null,
      basePrice: '20000000.00',
      rtmEligibleFormerTeamCode: null,
    });
  });

  it('rejects amounts exceeding database decimal precision', () => {
    const original = fixture();

    expect(() => build({
      ...original,
      rulebook: {
        ...original.rulebook,
        startingPurse: '10000000000.00',
      },
    })).toThrow();
  });

  it('does not invent missing bowling classification evidence', () => {
    const original = fixture();

    expect(() => build({
      ...original,
      queueMode: 'SET_WISE',
      eligibility: {
        ...original.eligibility,
        datasetPlayers: original.eligibility.datasetPlayers.map(
          item => item.playerId === player(2).playerId
            ? { ...item, role: 'BOWLER' as const }
            : item,
        ),
      },
    })).toThrow();
  });
});
