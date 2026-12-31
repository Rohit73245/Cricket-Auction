import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
  type AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  readOfficialFreshSquadClosureState,
} from './shared-auction-closure-state.js';

import {
  closeExpiredFreshSquadAuction,
  closeOrRecoverExpiredFreshSquadAuction,
  closeOrRecoverAuthorizedFreshSquadAuction,
} from './shared-auction-closure-prisma.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./shared-auction-closure-state.js', () => ({
  readOfficialFreshSquadClosureState: vi.fn(),
}));

const NOW = Date.parse('2026-12-30T12:00:00.000Z');

const AUCTION = '00000000-0000-4000-8000-000000000001';
const HOST = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-000000000003';

const TEAM1 = 'team-1';
const TEAM2 = 'team-2';

const authenticated = {
  identity: {
    userId: HOST,
    sessionId: SESSION,
    expiresAt: Math.floor(NOW / 1000) + 3600,
  },
} as unknown as AuthenticatedSession;

function fixture(
  overrides: Record<string, unknown> = {},
) {
  const auction = {
    id: AUCTION,
    hostUserId: HOST,
    mode: 'EXISTING_LEAGUE',
    format: 'FRESH_SQUAD',
    status: 'COMPLETED',
    phase: 'FINISHED',
    queueMode: 'ALL_PLAYERS',
    datasetId: 'dataset-1',
    rulebookId: 'rulebook-1',
    leagueRulesId: null,
    configurationLockedAt: new Date(NOW - 120000),
    queueFinalizedAt: new Date(NOW - 110000),
    finalReviewStartedAt: new Date(NOW - 10000),
    finalReviewEndsAt: new Date(NOW + 50000),
    currentSetNumber: null,
    preparationEndsAt: null,
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    ...overrides,
  };

  const player = {
    id: 'auction-player-1',
    auctionId: AUCTION,
    playerId: 'player-1',
    status: 'NOT_AUCTIONED',
    teamId: null,
    soldPrice: null,
    biddingStartedAt: null,
    biddingEndsAt: null,
    completedAt: null,
  };

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([
      { id: AUCTION },
    ]),
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn(),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue([
        { id: TEAM1, auctionId: AUCTION },
        { id: TEAM2, auctionId: AUCTION },
      ]),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([player]),
      updateMany: vi.fn(),
    },
  };

  const transaction = vi.fn(
    async (
      work: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => work(tx as unknown as Prisma.TransactionClient),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  return { prisma, tx, transaction, auction, player };
}

function assertNoWrites(f: ReturnType<typeof fixture>) {
  expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  expect(f.tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
}

describe('Recovery-aware permanent Fresh Squad closure', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    vi.mocked(authorizeAuctionTransaction).mockResolvedValue({
      auctionId: AUCTION,
      userId: HOST,
      sessionId: SESSION,
      sessionExpiresAt: NOW + 60000,
      permission: 'CONTROL',
      teamId: null,
      emailVerified: true,
    } as unknown as AuthorizedAuctionActor);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('recovers a previously completed early closure without writes', async () => {
    const f = fixture();

    const result = await closeOrRecoverExpiredFreshSquadAuction(
      f.prisma,
      AUCTION,
    );

    expect(result).toEqual({
      kind: 'ALREADY_COMPLETED',
      auctionId: AUCTION,
      status: 'COMPLETED',
      phase: 'FINISHED',
      finalReviewStartedAt:
        new Date(NOW - 10000).toISOString(),
      finalReviewEndsAt:
        new Date(NOW + 50000).toISOString(),
    });

    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: 'Serializable',
      }),
    );

    expect(readOfficialFreshSquadClosureState)
      .not.toHaveBeenCalled();

    assertNoWrites(f);
  });

  it('uses existing CONTROL authorization before host recovery', async () => {
    const f = fixture();

    const result = await closeOrRecoverAuthorizedFreshSquadAuction(
      f.prisma,
      authenticated,
      AUCTION,
    );

    expect(result.kind).toBe('ALREADY_COMPLETED');

    expect(authorizeAuctionTransaction).toHaveBeenCalledWith(
      f.tx,
      authenticated,
      {
        auctionId: AUCTION,
        permission: 'CONTROL',
      },
    );

    assertNoWrites(f);
  });

  it('rejects an unauthorized host', async () => {
    const f = fixture();

    vi.mocked(authorizeAuctionTransaction)
      .mockRejectedValueOnce(new ForbiddenException());

    await expect(
      closeOrRecoverAuthorizedFreshSquadAuction(
        f.prisma,
        authenticated,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(f.tx.auction.findUnique).not.toHaveBeenCalled();

    assertNoWrites(f);
  });

  it('rejects a different persisted host', async () => {
    const f = fixture({ hostUserId: SESSION });

    await expect(
      closeOrRecoverAuthorizedFreshSquadAuction(
        f.prisma,
        authenticated,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(f.tx.auctionPlayer.findMany).not.toHaveBeenCalled();

    assertNoWrites(f);
  });

  it('rechecks host session expiration before returning', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockImplementationOnce(async () => {
      vi.setSystemTime(NOW + 61000);
      return [f.player];
    });

    await expect(
      closeOrRecoverAuthorizedFreshSquadAuction(
        f.prisma,
        authenticated,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    assertNoWrites(f);
  });

  it.each([
    { format: null },
    { format: 'OFFICIAL_RETENTION' },
    { mode: 'CUSTOM' },
    { phase: 'BIDDING' },
    { datasetId: null },
    { rulebookId: null },
    { queueMode: null },
    { emergencyPausedAt: new Date(NOW) },
    { finalReviewEndsAt: new Date(NOW + 51000) },
  ])('rejects invalid completed state %j', async overrides => {
    const f = fixture(overrides);

    await expect(
      closeOrRecoverExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    assertNoWrites(f);
  });

  it.each(['LIVE', 'QUEUED'])(
    'rejects unresolved %s inventory',
    async status => {
      const f = fixture();

      f.tx.auctionPlayer.findMany.mockResolvedValueOnce([
        { ...f.player, status },
      ]);

      await expect(
        closeOrRecoverExpiredFreshSquadAuction(
          f.prisma,
          AUCTION,
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      assertNoWrites(f);
    },
  );

  it('rejects a duplicate final player row', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockResolvedValueOnce([
      f.player,
      f.player,
    ]);

    await expect(
      closeOrRecoverExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    assertNoWrites(f);
  });

  it('rejects unpresented players with bidding history', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockResolvedValueOnce([
      {
        ...f.player,
        biddingStartedAt: new Date(NOW - 1000),
      },
    ]);

    await expect(
      closeOrRecoverExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    assertNoWrites(f);
  });

  it('rejects sold players referencing a foreign team', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockResolvedValueOnce([
      {
        ...f.player,
        status: 'SOLD',
        teamId: 'foreign-team',
        soldPrice: 100,
      },
    ]);

    await expect(
      closeOrRecoverExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    assertNoWrites(f);
  });

  it('rejects an empty final player inventory', async () => {
    const f = fixture();

    f.tx.auctionPlayer.findMany.mockResolvedValueOnce([]);

    await expect(
      closeOrRecoverExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    assertNoWrites(f);
  });

  it('rejects an unavailable parent lock', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValueOnce([]);

    await expect(
      closeOrRecoverExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.tx.auction.findUnique).not.toHaveBeenCalled();
    assertNoWrites(f);
  });

  it('does not close an active review before its deadline', async () => {
    const f = fixture({
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
    });

    await expect(
      closeOrRecoverExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toThrow(/deadline has not elapsed/);

    assertNoWrites(f);
  });

  it('delegates expired active reviews to existing integrity validation', async () => {
    const f = fixture({
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
      finalReviewStartedAt: new Date(NOW - 60000),
      finalReviewEndsAt: new Date(NOW),
    });

    const error = new ConflictException(
      'Existing integrity validation rejection',
    );

    vi.mocked(readOfficialFreshSquadClosureState)
      .mockRejectedValueOnce(error);

    await expect(
      closeOrRecoverExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toBe(error);

    expect(readOfficialFreshSquadClosureState)
      .toHaveBeenCalledWith(
        f.tx,
        AUCTION,
        'AUTOMATIC',
        expect.any(Date),
      );

    assertNoWrites(f);
  });

  it('preserves completed-state rejection in the original strict adapter', async () => {
    const f = fixture();

    await expect(
      closeExpiredFreshSquadAuction(
        f.prisma,
        AUCTION,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    assertNoWrites(f);
  });
});
