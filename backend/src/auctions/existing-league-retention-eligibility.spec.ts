import { describe, expect, it } from 'vitest';

import type {
  FreshSquadPoolDatasetPlayer,
} from './fresh-squad-player-pool.policy.js';

import {
  buildExistingLeagueRetentionEligibility,
  type ExistingLeagueRetentionEligibilityInput,
} from './existing-league-retention-eligibility.js';

const datasetId = '10000000-0000-4000-8000-000000000001';

function id(value: number) {
  return `20000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
}

function player(
  number: number,
  overrides: Partial<FreshSquadPoolDatasetPlayer> = {},
): FreshSquadPoolDatasetPlayer {
  return {
    datasetId,
    playerId: id(number),
    playerName: `Synthetic Player ${number}`,
    classification: 'CAPPED',
    isOverseas: false,
    isIndianUncapped: false,
    historicalTeamCode: 'A',
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: true,
    isEligibleReleasedPlayer: true,
    basePrice: '3000000.00',
    priceSource: 'OFFICIAL',
    officialSerial: number,
    officialSetNumber: 1,
    officialSetCode: 'BA1',
    ...overrides,
  };
}

function fixture(
  overrides: Partial<ExistingLeagueRetentionEligibilityInput> = {},
): ExistingLeagueRetentionEligibilityInput {
  return {
    datasetId,
    datasetTeams: [
      { datasetId, teamCode: 'A', teamName: 'Team A' },
      { datasetId, teamCode: 'B', teamName: 'Team B' },
      { datasetId, teamCode: 'C', teamName: 'Team C' },
    ],
    datasetPlayers: [
      player(1, {
        officialRetainedTeamCode: 'B',
      }),
      player(2, {
        classification: 'UNCAPPED',
        isIndianUncapped: true,
        isOfficialAuctionListed: false,
        basePrice: null,
        priceSource: null,
        officialSerial: null,
        officialSetNumber: null,
        officialSetCode: null,
      }),
      player(3, {
        historicalTeamCode: 'B',
        isOfficialAuctionListed: false,
        basePrice: null,
        priceSource: null,
        officialSerial: null,
        officialSetNumber: null,
        officialSetCode: null,
      }),
      player(4, {
        historicalTeamCode: null,
      }),
      player(5, {
        historicalTeamCode: 'C',
      }),
      player(6, {
        isOfficialAuctionListed: false,
        isEligibleReleasedPlayer: false,
        basePrice: null,
        priceSource: null,
      }),
    ],
    participatingTeamCodes: ['A', 'B'],
    maximumSquadSize: 25,
    retentions: [],
    ...overrides,
  };
}

describe('Existing League verified retention eligibility', () => {
  it('uses historical ownership instead of upcoming traded ownership', () => {
    const result = buildExistingLeagueRetentionEligibility(
      fixture({
        retentions: [{
          playerKey: id(1),
          teamCode: 'A',
        }],
      }),
    );

    expect(result.retainedPlayers[0]).toMatchObject({
      playerId: id(1),
      teamCode: 'A',
      classification: 'CAPPED',
    });
  });

  it('rejects retention by the upcoming traded team', () => {
    expect(() => buildExistingLeagueRetentionEligibility(
      fixture({
        retentions: [{
          playerKey: id(1),
          teamCode: 'B',
        }],
      }),
    )).toThrow();
  });

  it('recognizes verified uncapped Indian classification', () => {
    const result = buildExistingLeagueRetentionEligibility(
      fixture({
        retentions: [{
          playerKey: id(2),
          teamCode: 'A',
        }],
      }),
    );

    expect(result.retainedPlayers[0].classification)
      .toBe('INDIAN_UNCAPPED');
  });

  it.each([
    { classification: 'ASSOCIATE' as const },
    { classification: null },
    {
      classification: 'UNCAPPED' as const,
      isOverseas: true,
      isIndianUncapped: false,
    },
    {
      classification: 'CAPPED' as const,
      isIndianUncapped: true,
    },
  ])('rejects unsupported or contradictory classification', overrides => {
    expect(() => buildExistingLeagueRetentionEligibility(
      fixture({
        datasetPlayers: [player(1, overrides)],
        retentions: [{
          playerKey: id(1), teamCode: 'A',
        }],
      }),
    )).toThrow();
  });

  it('rejects historical-only players without verified eligibility', () => {
    expect(() => buildExistingLeagueRetentionEligibility(
      fixture({
        retentions: [{
          playerKey: id(6),
          teamCode: 'A',
        }],
      }),
    )).toThrow();
  });

  it('rejects retention of a player without a verified former team', () => {
    expect(() => buildExistingLeagueRetentionEligibility(
      fixture({
        retentions: [{
          playerKey: id(4),
          teamCode: 'A',
        }],
      }),
    )).toThrow();
  });

  it('preserves official auction base prices', () => {
    const result = buildExistingLeagueRetentionEligibility(fixture());

    expect(result.releasedByParticipatingTeams.find(
      p => p.playerId === id(1),
    )).toMatchObject({
      basePrice: '3000000.00',
      priceSource: 'OFFICIAL',
      rtmEligibleFormerTeamCode: 'A',
    });
  });

  it('applies only the approved capped and uncapped fallback prices', () => {
    const result = buildExistingLeagueRetentionEligibility(fixture());

    expect(result.releasedByParticipatingTeams.find(
      p => p.playerId === id(2),
    )).toMatchObject({
      basePrice: '5000000.00',
      priceSource: 'RETAINED_FALLBACK',
    });

    expect(result.releasedByParticipatingTeams.find(
      p => p.playerId === id(3),
    )).toMatchObject({
      basePrice: '20000000.00',
      priceSource: 'RETAINED_FALLBACK',
    });
  });

  it('does not grant former-team RTM to unassigned official players', () => {
    const result = buildExistingLeagueRetentionEligibility(fixture());

    expect(result.officialListedWithoutFormerTeam[0])
      .toMatchObject({
        playerId: id(4),
        rtmEligibleFormerTeamCode: null,
      });
  });

  it('releases eligible nonparticipating candidates for normal bidding', () => {
    const result = buildExistingLeagueRetentionEligibility(fixture());

    expect(result.releasedByNonParticipatingTeams.map(item => item.playerId))
      .toEqual([id(5)]);
  });

  it('excludes retained players from released candidates', () => {
    const result = buildExistingLeagueRetentionEligibility(
      fixture({
        retentions: [{
          playerKey: id(1),
          teamCode: 'A',
        }],
      }),
    );

    expect(result.releasedByParticipatingTeams.some(
      p => p.playerId === id(1),
    )).toBe(false);

    expect(result.slotPlan.teams[0].rtmEntitlementIfFinalized)
      .toBe(5);
  });

  it('rejects unknown participation', () => {
    expect(() => buildExistingLeagueRetentionEligibility(
      fixture({
        participatingTeamCodes: ['A', 'UNKNOWN'],
      }),
    )).toThrow(/unknown participating team/);
  });

  it('enforces the official cap through the shared slot calculation', () => {
    expect(() => buildExistingLeagueRetentionEligibility(
      fixture({
        datasetPlayers: Array.from(
          { length: 6 }, (_, i) => player(i + 1),
        ),
        retentions: Array.from(
          { length: 6 },
          (_, i) => ({
            playerKey: id(i + 1),
            teamCode: 'A',
          }),
        ),
      }),
    )).toThrow(/capped player limit/);
  });

  it('rejects duplicate retention assignments', () => {
    expect(() => buildExistingLeagueRetentionEligibility(
      fixture({
        retentions: [
          { playerKey: id(1), teamCode: 'A' },
          { playerKey: id(1), teamCode: 'A' },
        ],
      }),
    )).toThrow(/duplicate retained player/);
  });
});
