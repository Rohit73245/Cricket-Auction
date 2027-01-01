import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./fresh-squad-initialization-plan.js', () => ({
  buildFreshSquadInitializationPlan: vi.fn(),
}));

import {
  buildFreshSquadInitializationPlan,
} from './fresh-squad-initialization-plan.js';

import {
  buildOfficialRetentionDraftPlan,
  type OfficialRetentionDraftPlanInput,
} from './official-retention-initialization-plan.js';

type QueueInput = Parameters<
  typeof buildFreshSquadInitializationPlan
>[0];

type QueuePlan = ReturnType<
  typeof buildFreshSquadInitializationPlan
>;

function mockQueue(input: QueueInput): QueuePlan {
  return {
    datasetId: input.datasetId,
    queueMode: input.queueMode,
    playerCount: input.datasetPlayers.length,
    players: input.datasetPlayers.map((player, index) => ({
      playerId: player.playerId,
      basePrice: player.basePrice,
      officialSerial: player.officialSerial,
      queueOrder: index + 1,
      setNumber: null,
      setCode: null,
      setAssignmentSource: null,
      status: 'QUEUED',
      teamId: null,
      soldPrice: null,
    })),
  } as unknown as QueuePlan;
}

function fixture(): OfficialRetentionDraftPlanInput {
  function player(
    playerId: string,
    teamCode: string | null,
    listed: boolean,
    serial: number | null,
  ) {
    return {
      datasetId: 'dataset',
      playerId,
      officialRetainedTeamCode: teamCode,
      officialSalary: teamCode ? '10.00' : null,
      officialRetentionDeduction: teamCode ? '20.00' : null,
      isOverseas: false,
      isOfficialAuctionListed: listed,
      basePrice: listed ? '2.00' : null,
      officialSerial: serial,
    };
  }

  return {
    datasetId: 'dataset',
    teamPurse: '100.00',
    maximumSquadSize: 25,
    selectedTeamCodes: ['A', 'B'],
    excludedPlayerIds: [],
    queueMode: 'ALL_PLAYERS',
    datasetTeams: ['A', 'B', 'C'].map(teamCode => ({
      datasetId: 'dataset',
      teamCode,
      teamName: `Team ${teamCode}`,
      officialTotalSpent: '20.00',
      officialRemainingPurse: '80.00',
      officialRetainedCount: 1,
      officialOverseasCount: 0,
    })),
    datasetPlayers: [
      player('retained-a', 'A', true, 1),
      player('retained-b', 'B', false, null),
      player('retained-c', 'C', true, 2),
      player('official-1', null, true, 3),
      player('official-2', null, true, 4),
      player('unlisted', null, false, null),
    ],
  } as unknown as OfficialRetentionDraftPlanInput;
}

const builder = vi.mocked(buildFreshSquadInitializationPlan);

describe('Official Retention draft queue boundary', () => {
  beforeEach(() => {
    builder.mockReset();
    builder.mockImplementation(mockQueue);
  });

  it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
    'reuses the existing queue builder for %s',
    queueMode => {
      const result = buildOfficialRetentionDraftPlan({
        ...fixture(),
        queueMode,
      });

      expect(result.retention.retainedPlayers).toHaveLength(2);
      expect(result.queue.playerCount).toBe(2);

      expect(
        builder.mock.calls[0][0].datasetPlayers.map(p => p.playerId),
      ).toEqual(['official-1', 'official-2']);

      expect(builder.mock.calls[0][0].queueMode).toBe(queueMode);
    },
  );

  it('rejects manual official pool exclusions', () => {
    expect(() => buildOfficialRetentionDraftPlan({
      ...fixture(),
      excludedPlayerIds: ['official-1'],
    })).toThrow(/exclusions/);

    expect(builder).not.toHaveBeenCalled();
  });

  it('rejects an empty official auction pool', () => {
    const input = fixture();

    expect(() => buildOfficialRetentionDraftPlan({
      ...input,
      datasetPlayers: input.datasetPlayers.filter(
        p => !p.playerId.startsWith('official-'),
      ),
    })).toThrow(/empty official auction/);

    expect(builder).not.toHaveBeenCalled();
  });

  it('rejects incomplete queue output', () => {
    builder.mockImplementationOnce(input => ({
      ...mockQueue(input),
      playerCount: 1,
    }));

    expect(() => buildOfficialRetentionDraftPlan(fixture()))
      .toThrow(/inventory mismatch/);
  });

  it('rejects duplicate allocation output', () => {
    builder.mockImplementationOnce(input => {
      const plan = mockQueue(input);
      return {
        ...plan,
        players: [plan.players[0], plan.players[0]],
      };
    });

    expect(() => buildOfficialRetentionDraftPlan(fixture()))
      .toThrow(/queue allocation/);
  });

  it('rejects retained player allocation into the queue', () => {
    builder.mockImplementationOnce(input => {
      const plan = mockQueue(input);

      return {
        ...plan,
        players: [
          { ...plan.players[0], playerId: 'retained-a' },
          plan.players[1],
        ],
      };
    });

    expect(() => buildOfficialRetentionDraftPlan(fixture()))
      .toThrow(/queue allocation/);
  });

  it('rejects fallback or substituted base prices', () => {
    builder.mockImplementationOnce(input => {
      const plan = mockQueue(input);

      return {
        ...plan,
        players: [
          { ...plan.players[0], basePrice: '1.00' },
          plan.players[1],
        ],
      };
    });

    expect(() => buildOfficialRetentionDraftPlan(fixture()))
      .toThrow(/queue allocation/);
  });

  it('rejects altered official serials', () => {
    builder.mockImplementationOnce(input => {
      const plan = mockQueue(input);

      return {
        ...plan,
        players: [
          { ...plan.players[0], officialSerial: 99 },
          plan.players[1],
        ],
      };
    });

    expect(() => buildOfficialRetentionDraftPlan(fixture()))
      .toThrow(/queue allocation/);
  });

  it('rejects cross-dataset output', () => {
    builder.mockImplementationOnce(input => ({
      ...mockQueue(input),
      datasetId: 'other',
    }));

    expect(() => buildOfficialRetentionDraftPlan(fixture()))
      .toThrow(/inventory mismatch/);
  });

  it('rejects a changed queue mode', () => {
    builder.mockImplementationOnce(input => ({
      ...mockQueue(input),
      queueMode: 'SET_WISE',
    }));

    expect(() => buildOfficialRetentionDraftPlan(fixture()))
      .toThrow(/inventory mismatch/);
  });

  it('rejects incorrect queue order', () => {
    builder.mockImplementationOnce(input => {
      const plan = mockQueue(input);

      return {
        ...plan,
        players: [
          { ...plan.players[0], queueOrder: 2 },
          plan.players[1],
        ],
      };
    });

    expect(() => buildOfficialRetentionDraftPlan(fixture()))
      .toThrow(/queue allocation/);
  });
});
