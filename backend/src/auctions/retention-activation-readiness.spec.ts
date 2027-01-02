import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { Prisma } from '../../generated/prisma/client.js';

import {
  inspectRetentionQueueActivationReadiness,
} from './custom-retention-runtime-integration.js';

describe('Retention activation readiness', () => {
  const auctionId = '11111111-1111-4111-8111-111111111111';

  function fixture(
    format: 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION' = 'CUSTOM_RETENTION',
    mode: 'EXISTING_LEAGUE' | 'CUSTOM' = 'CUSTOM',
    queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
  ) {
    const lockedAt = new Date('2027-01-02T04:00:00Z');

    const auction = {
      id: auctionId,
      format,
      mode,
      status: 'DRAFT',
      phase: 'IDLE',
      queueMode,
      configurationLockedAt: lockedAt,
      queueFinalizedAt: new Date('2027-01-02T04:05:00Z') as Date | null,
    };

    const teams = ['A', 'B'].map(team => ({
      id: team,
      ownerUserId: 'owner-' + team as string | null,
      retentionInitializedAt: lockedAt as Date | null,
    }));

    const players = [1, 2].map(index => ({
      id: 'player-' + index,
      queueOrder: index,
      status: 'QUEUED',
      teamId: null,
      soldPrice: null,
      setNumber: queueMode === 'SET_WISE' ? 1 : null,
      setCode: queueMode === 'SET_WISE' ? 'BAT1' : null,
    }));

    const tx = {
      auction: {
        findUnique: vi.fn().mockResolvedValue(auction),
      },
      auctionTeam: {
        findMany: vi.fn().mockResolvedValue(teams),
      },
      auctionPlayer: {
        findMany: vi.fn().mockResolvedValue(players),
      },
      auctionCustomRetentionRtmDecision: {
        count: vi.fn().mockResolvedValue(0),
      },
    };

    return {
      auction,
      teams,
      players,
      tx,
      execute: () => inspectRetentionQueueActivationReadiness(
        tx as unknown as Prisma.TransactionClient,
        auctionId,
      ),
    };
  }

  it.each([
    ['OFFICIAL_RETENTION', 'EXISTING_LEAGUE', 'ALL_PLAYERS'],
    ['OFFICIAL_RETENTION', 'EXISTING_LEAGUE', 'SET_WISE'],
    ['CUSTOM_RETENTION', 'EXISTING_LEAGUE', 'ALL_PLAYERS'],
    ['CUSTOM_RETENTION', 'EXISTING_LEAGUE', 'SET_WISE'],
    ['CUSTOM_RETENTION', 'CUSTOM', 'ALL_PLAYERS'],
    ['CUSTOM_RETENTION', 'CUSTOM', 'SET_WISE'],
  ] as const)(
    'accepts a valid finalized draft: %s / %s / %s',
    async (format, mode, queueMode) => {
      const f = fixture(format, mode, queueMode);

      await expect(f.execute()).resolves.toMatchObject({
        auctionId,
        format,
        mode,
        queueMode,
        participatingTeamCount: 2,
        queuedPlayerCount: 2,
        readyToActivate: true,
      });
    },
  );

  it('rejects an unfinalized queue', async () => {
    const f = fixture();
    f.auction.queueFinalizedAt = null;

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects a finalization timestamp before initialization', async () => {
    const f = fixture();

    f.auction.queueFinalizedAt = new Date(
      '2027-01-02T03:59:00Z',
    );

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects activation of a non-draft auction', async () => {
    const f = fixture();
    f.auction.status = 'ACTIVE';

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects an unowned Custom Retention team', async () => {
    const f = fixture();
    f.teams[0]!.ownerUserId = null;

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects an uninitialized team', async () => {
    const f = fixture();
    f.teams[0]!.retentionInitializedAt = null;

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects an already processed queue entry', async () => {
    const f = fixture();
    f.players[0]!.status = 'LIVE';

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects noncontiguous queue ordering', async () => {
    const f = fixture();
    f.players[1]!.queueOrder = 4;

    await expect(f.execute()).rejects.toThrow();
  });

  it('rejects historical RTM decisions before initial activation', async () => {
    const f = fixture();

    f.tx.auctionCustomRetentionRtmDecision.count.mockResolvedValue(1);

    await expect(f.execute()).rejects.toThrow();

    expect(
      f.tx.auctionCustomRetentionRtmDecision.count,
    ).toHaveBeenCalledWith({
      where: { auctionId },
    });
  });
});
