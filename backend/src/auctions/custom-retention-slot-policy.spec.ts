import { describe, expect, it } from 'vitest';

import {
  calculateCustomRetentionSlots,
  type RetentionSlotInput,
  type PreviousRetentionPlayer,
} from './custom-retention-slot-policy.js';

const players: PreviousRetentionPlayer[] = [
  ...Array.from({ length: 7 }, (_, i) => ({
    playerKey: `C${i + 1}`,
    previousTeamCode: 'A',
    classification: 'CAPPED' as const,
  })),
  ...Array.from({ length: 3 }, (_, i) => ({
    playerKey: `U${i + 1}`,
    previousTeamCode: 'A',
    classification: 'INDIAN_UNCAPPED' as const,
  })),
  {
    playerKey: 'B1',
    previousTeamCode: 'B',
    classification: 'CAPPED',
  },
  {
    playerKey: 'UNKNOWN_CLASS',
    previousTeamCode: 'A',
  },
];

function input(
  keys: string[] = [],
): RetentionSlotInput {
  return {
    rules: {
      mode: 'EXISTING_LEAGUE',
      maximumSquadSize: 25,
    },
    teamCodes: ['A', 'B'],
    previousPlayers: players,
    retentions: keys.map(playerKey => ({
      playerKey,
      teamCode: 'A',
    })),
  };
}

describe('Custom Retention slot and RTM accounting', () => {
  it('allows six official retention slots', () => {
    const result = calculateCustomRetentionSlots(input([
      'C1', 'C2', 'C3', 'C4', 'U1', 'U2',
    ]));

    expect(result.teams[0].retainedCount).toBe(6);
    expect(result.teams[0].rtmEntitlementIfFinalized).toBe(0);
  });

  it('allows five capped and one uncapped player', () => {
    expect(calculateCustomRetentionSlots(input([
      'C1', 'C2', 'C3', 'C4', 'C5', 'U1',
    ])).teams[0].retainedCount).toBe(6);
  });

  it('rejects more than six official retentions', () => {
    expect(() => calculateCustomRetentionSlots(input([
      'C1', 'C2', 'C3', 'C4', 'C5', 'U1', 'U2',
    ]))).toThrow(/retention slot limit/);
  });

  it('rejects six capped players', () => {
    expect(() => calculateCustomRetentionSlots(input([
      'C1', 'C2', 'C3', 'C4', 'C5', 'C6',
    ]))).toThrow(/capped player limit/);
  });

  it('rejects three uncapped Indian players', () => {
    expect(() => calculateCustomRetentionSlots(
      input(['U1', 'U2', 'U3']),
    )).toThrow(/uncapped Indian player limit/);
  });

  it('calculates remaining RTM and category capacity', () => {
    const result = calculateCustomRetentionSlots(input([
      'C1', 'C2', 'C3', 'C4', 'C5',
    ]));

    expect(result.teams[0]).toMatchObject({
      rtmEntitlementIfFinalized: 1,
      remainingCappedSlots: 0,
      remainingIndianUncappedSlots: 1,
    });
  });

  it('rejects retentions belonging to a different team', () => {
    expect(() => calculateCustomRetentionSlots(
      input(['B1']),
    )).toThrow(/previous team mismatch/);
  });

  it('rejects duplicate selected players', () => {
    expect(() => calculateCustomRetentionSlots(
      input(['C1', 'C1']),
    )).toThrow(/duplicate retained player/);
  });

  it('rejects unknown players', () => {
    expect(() => calculateCustomRetentionSlots(
      input(['MISSING']),
    )).toThrow(/unknown team or player/);
  });

  it('rejects unverified official classifications', () => {
    expect(() => calculateCustomRetentionSlots(
      input(['UNKNOWN_CLASS']),
    )).toThrow(/unverified official classification/);
  });

  it('does not impose the official six-slot cap on custom auctions', () => {
    const result = calculateCustomRetentionSlots({
      ...input(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7']),
      rules: {
        mode: 'CUSTOM',
        maximumSquadSize: 20,
        maximumRetentionSlots: 8,
        rtmEnabled: true,
      },
    });

    expect(result.teams[0]).toMatchObject({
      retainedCount: 7,
      rtmEntitlementIfFinalized: 1,
      remainingCappedSlots: null,
    });
  });

  it('allows custom players without official classification', () => {
    const result = calculateCustomRetentionSlots({
      ...input(['UNKNOWN_CLASS']),
      rules: {
        mode: 'CUSTOM',
        maximumSquadSize: 20,
        maximumRetentionSlots: 3,
        rtmEnabled: false,
      },
    });

    expect(result.teams[0]).toMatchObject({
      retainedCount: 1,
      remainingRetentionSlots: 2,
      rtmEntitlementIfFinalized: 0,
    });
  });

  it('rejects custom slots above the maximum squad size', () => {
    expect(() => calculateCustomRetentionSlots({
      ...input(),
      rules: {
        mode: 'CUSTOM',
        maximumSquadSize: 10,
        maximumRetentionSlots: 11,
        rtmEnabled: true,
      },
    })).toThrow(/configured retention rules/);
  });

  it.each([-1, 1.5, NaN, Infinity])(
    'rejects invalid custom slot count %s',
    maximumRetentionSlots => {
      expect(() => calculateCustomRetentionSlots({
        ...input(),
        rules: {
          mode: 'CUSTOM',
          maximumSquadSize: 10,
          maximumRetentionSlots,
          rtmEnabled: true,
        },
      })).toThrow();
    },
  );

  it('supports zero configured retention slots', () => {
    const result = calculateCustomRetentionSlots({
      ...input(),
      rules: {
        mode: 'CUSTOM',
        maximumSquadSize: 10,
        maximumRetentionSlots: 0,
        rtmEnabled: false,
      },
    });

    expect(result.teams[0].rtmEntitlementIfFinalized).toBe(0);
  });

  it('calculates independent team entitlements', () => {
    const result = calculateCustomRetentionSlots(input(['C1']));

    expect(result.teams[0].rtmEntitlementIfFinalized).toBe(5);
    expect(result.teams[1].rtmEntitlementIfFinalized).toBe(6);
  });
});
