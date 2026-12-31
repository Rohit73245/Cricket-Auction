import { describe, expect, it } from 'vitest';

import {
  buildFreshSquadFinalizationPlan as finalize,
} from './fresh-squad-finalization-plan.js';

import {
  buildFreshSquadInitializationPlan as initialize,
} from './fresh-squad-initialization-plan.js';

import type {
  BoundQueueDatasetPlayer,
  FreshSquadQueueInput,
} from './fresh-squad-queue-input.policy.js';

const datasetId =
  '10000000-0000-4000-8000-000000000001';

function id(n: number): string {
  return `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function official(
  n: number,
  serial: number,
): BoundQueueDatasetPlayer {
  return {
    datasetId,
    playerId: id(n),
    playerName: `Synthetic Official ${n}`,
    role: 'BATTER',
    classification: 'CAPPED',
    isOverseas: false,
    isIndianUncapped: false,
    historicalTeamCode: null,
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: true,
    isEligibleReleasedPlayer: false,
    basePrice: '3000000.00',
    priceSource: 'OFFICIAL',
    officialSerial: serial,
    officialSetNumber: 1,
    officialSetCode: 'BA1',
    sourceEvidence: {},
  };
}

function retained(
  n: number,
  classification: 'CAPPED' | 'UNCAPPED' = 'CAPPED',
  role: 'BATTER' | 'ALL_ROUNDER' = 'BATTER',
): BoundQueueDatasetPlayer {
  return {
    ...official(n, n),
    playerName: `Synthetic Retained ${n}`,
    role,
    classification,
    isIndianUncapped: classification === 'UNCAPPED',
    officialRetainedTeamCode: 'MI',
    isOfficialAuctionListed: false,
    basePrice:
      classification === 'CAPPED'
        ? '20000000.00'
        : '5000000.00',
    priceSource: 'RETAINED_FALLBACK',
    officialSerial: null,
    officialSetNumber: null,
    officialSetCode: null,
  };
}

const input: FreshSquadQueueInput = {
  datasetId,
  datasetPlayers: [
    official(8, 2),
    retained(3),
    retained(6, 'UNCAPPED'),
    retained(1),
    retained(4, 'CAPPED', 'ALL_ROUNDER'),
    official(7, 1),
    retained(2),
    retained(5, 'UNCAPPED'),
  ],
  excludedPlayerIds: [],
  queueMode: 'ALL_PLAYERS',
};

const modes = ['ALL_PLAYERS', 'SET_WISE'] as const;

const noSwap = (max: number) => max - 1;
const swap = () => 0;

describe.each(modes)(
  'Fresh Squad finalization: %s',
  queueMode => {
    const config = {
      ...input,
      queueMode,
    };

    it('preserves dataset and queue mode', () => {
      const result = finalize(config, swap);

      expect(result.datasetId).toBe(datasetId);
      expect(result.queueMode).toBe(queueMode);
      expect(result.playerCount).toBe(8);
    });

    it('actually randomizes multi-player retained groups', () => {
      const first = finalize(config, noSwap);
      const second = finalize(config, swap);

      expect(first.players.map(p => p.playerId))
        .not.toEqual(second.players.map(p => p.playerId));
    });

    it('preserves official serial ordering', () => {
      const result = finalize(config, swap);

      expect(
        result.players
          .filter(p => p.officialSerial !== null)
          .map(p => p.playerId),
      ).toEqual([id(7), id(8)]);
    });

    it('keeps official players after retained players', () => {
      const result = finalize(config, swap);

      expect(
        result.players.slice(-2).map(p => p.playerId),
      ).toEqual([id(7), id(8)]);
    });

    it('preserves capped and uncapped boundaries', () => {
      const result = finalize(config, swap);

      expect(
        result.players.slice(0, 4)
          .map(p => p.playerId).sort(),
      ).toEqual([id(1), id(2), id(3), id(4)]);

      expect(
        result.players.slice(4, 6)
          .map(p => p.playerId).sort(),
      ).toEqual([id(5), id(6)]);
    });

    it('preserves retained role group boundaries', () => {
      const baseline = initialize(config);
      const result = finalize(config, swap);

      const roles = new Map(
        config.datasetPlayers.map(
          p => [p.playerId, p.role],
        ),
      );

      expect(
        result.players.map(p => roles.get(p.playerId)),
      ).toEqual(
        baseline.players.map(p => roles.get(p.playerId)),
      );
    });

    it('preserves every player exactly once', () => {
      const result = finalize(config, swap);

      expect(
        result.players.map(p => p.playerId).sort(),
      ).toEqual(
        config.datasetPlayers.map(p => p.playerId).sort(),
      );
    });

    it('assigns contiguous queue positions', () => {
      expect(
        finalize(config, swap).players.map(p => p.queueOrder),
      ).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('preserves all metadata except queue position', () => {
      const baseline = initialize(config);
      const result = finalize(config, swap);

      const byId = new Map(
        baseline.players.map(p => [p.playerId, p]),
      );

      for (const player of result.players) {
        expect(player).toEqual({
          ...byId.get(player.playerId),
          queueOrder: player.queueOrder,
        });
      }
    });

    it('honours host exclusions', () => {
      const result = finalize({
        ...config,
        excludedPlayerIds: [id(2), id(8)],
      }, swap);

      expect(result.playerCount).toBe(6);

      expect(result.players.map(p => p.playerId))
        .not.toContain(id(2));

      expect(result.players.map(p => p.playerId))
        .not.toContain(id(8));
    });

    it('rejects empty eligible inventory', () => {
      expect(() => finalize({
        ...config,
        excludedPlayerIds:
          config.datasetPlayers.map(p => p.playerId),
      }, swap)).toThrow();
    });

    it('rejects duplicate players', () => {
      expect(() => finalize({
        ...config,
        datasetPlayers: [
          ...config.datasetPlayers,
          config.datasetPlayers[0],
        ],
      }, swap)).toThrow();
    });

    it('rejects cross-dataset records', () => {
      expect(() => finalize({
        ...config,
        datasetPlayers: [{
          ...official(9, 1),
          datasetId:
            '10000000-0000-4000-8000-000000000002',
        }],
      }, swap)).toThrow();
    });

    it('rejects negative random indices', () => {
      expect(() => finalize(config, () => -1))
        .toThrow();
    });

    it('rejects out-of-range random indices', () => {
      expect(() => finalize(config, max => max))
        .toThrow();
    });

    it('rejects fractional random indices', () => {
      expect(() => finalize(config, () => 0.5))
        .toThrow();
    });

    it('rejects nonfinite random indices', () => {
      expect(() => finalize(config, () => NaN))
        .toThrow();
    });

    it('does not mutate source records', () => {
      const before = structuredClone(config);

      finalize(config, swap);

      expect(config).toEqual(before);
    });

    it('returns immutable plans and rows', () => {
      const result = finalize(config, swap);

      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.players)).toBe(true);
      expect(result.players.every(Object.isFrozen))
        .toBe(true);
    });

    it('supports the default cryptographic randomness', () => {
      const result = finalize(config);

      expect(result.playerCount).toBe(8);
      expect(new Set(
        result.players.map(p => p.playerId),
      ).size).toBe(8);
    });

    it('preserves single-player inventory', () => {
      const result = finalize({
        ...config,
        datasetPlayers: [official(7, 1)],
      }, () => {
        throw new Error('Unexpected random draw');
      });

      expect(result.playerCount).toBe(1);
      expect(result.players[0].queueOrder).toBe(1);
    });

    it('rejects unresolved released-only ordering', () => {
      expect(() => finalize({
        ...config,
        datasetPlayers: [
          ...config.datasetPlayers,
          {
            ...official(9, 3),
            isOfficialAuctionListed: false,
            isEligibleReleasedPlayer: true,
            officialSerial: null,
            officialSetNumber: null,
            officialSetCode: null,
          },
        ],
      }, swap)).toThrow();
    });
  },
);

describe('Finalization mode-specific protection', () => {
  it('keeps All Players set metadata empty', () => {
    const result = finalize(input, swap);

    expect(result.firstSetNumber).toBeNull();

    for (const player of result.players) {
      expect(player.setNumber).toBeNull();
      expect(player.setCode).toBeNull();
      expect(player.setAssignmentSource).toBeNull();
    }
  });

  it('preserves Set-wise operational set ordering', () => {
    const result = finalize({
      ...input,
      queueMode: 'SET_WISE',
    }, swap);

    expect(result.firstSetNumber).toBe(1);

    const sets = result.players.map(p => p.setNumber);

    expect(sets.every(n => n !== null)).toBe(true);

    expect(sets).toEqual(
      [...sets].sort((a, b) => Number(a) - Number(b)),
    );
  });

  it('requires reviewed retained bowling evidence', () => {
    expect(() => finalize({
      ...input,
      queueMode: 'SET_WISE',
      datasetPlayers: [
        ...input.datasetPlayers,
        {
          ...retained(9),
          role: 'BOWLER',
        },
      ],
    }, swap)).toThrow();
  });

  it('rejects unsupported queue modes', () => {
    expect(() => finalize({
      ...input,
      queueMode: 'UNKNOWN' as never,
    }, swap)).toThrow();
  });
});
