import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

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
  controlAuthorizedAuctionPause,
} from './shared-auction-pause-prisma.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

const NOW = Date.parse('2026-12-30T09:00:00.000Z');

const auctionId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const sessionId = '33333333-3333-4333-8333-333333333333';
const playerId = '44444444-4444-4444-8444-444444444444';

function fixture() {
  const authenticated = {
    identity: {
      userId,
      sessionId,
      expiresAt: Math.floor(NOW / 1000) + 3600,
    },
  } as unknown as AuthenticatedSession;

  const actor: AuthorizedAuctionActor = {
    userId,
    sessionId,
    emailVerified: true,
    sessionExpiresAt: NOW + 3600000,
    auctionId,
    permission: 'CONTROL',
    teamId: null,
  };

  const auction = {
    id: auctionId,
    hostUserId: userId,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'BIDDING',
    queueMode: 'ALL_PLAYERS',
    currentSetNumber: null as number | null,
    configurationLockedAt: new Date(NOW - 100000),
    queueFinalizedAt: new Date(NOW - 90000),
    rulebookId: 'rulebook-1',
    datasetId: 'dataset-1',
    preparationEndsAt: null as Date | null,
    emergencyPausedAt: null as Date | null,
    emergencyPauseRemainingMs: null as number | null,
    emergencyPausePhase: null as string | null,
    emergencyPausePlayerId: null as string | null,
  };

  const player = {
    id: playerId,
    auctionId,
    status: 'LIVE',
    setNumber: null as number | null,
    teamId: null as string | null,
    soldPrice: null,
    completedAt: null,
    biddingStartedAt: new Date(NOW - 10000),
    biddingEndsAt: new Date(NOW + 12345) as Date | null,
  };

  const db = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([player]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  const transaction = vi.fn(
    async (
      callback: (client: Prisma.TransactionClient) =>
        Promise<unknown>,
    ) => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  vi.mocked(authorizeAuctionTransaction)
    .mockResolvedValue(actor);

  function run(action: 'PAUSE' | 'RESUME') {
    return controlAuthorizedAuctionPause(
      prisma,
      authenticated,
      auctionId,
      action,
    );
  }

  function pausedBidding() {
    auction.status = 'PAUSED';
    auction.emergencyPausedAt = new Date(NOW - 60000);
    auction.emergencyPauseRemainingMs = 12345;
    auction.emergencyPausePhase = 'BIDDING';
    auction.emergencyPausePlayerId = playerId;
    player.biddingStartedAt = new Date(NOW - 70000);
    player.biddingEndsAt = new Date(NOW - 60000 + 12345);
  }

  function preparation() {
    auction.phase = 'SET_PREPARATION';
    auction.queueMode = 'SET_WISE';
    auction.currentSetNumber = 2;
    auction.preparationEndsAt = new Date(NOW + 45678);
    db.auctionPlayer.findMany.mockResolvedValue([]);
  }

  function pausedPreparation() {
    preparation();
    auction.status = 'PAUSED';
    auction.emergencyPausedAt = new Date(NOW - 120000);
    auction.emergencyPauseRemainingMs = 45678;
    auction.emergencyPausePhase = 'SET_PREPARATION';
    auction.preparationEndsAt =
      new Date(NOW - 120000 + 45678);
  }

  return {
    authenticated,
    actor,
    auction,
    player,
    db,
    tx,
    transaction,
    run,
    pausedBidding,
    preparation,
    pausedPreparation,
  };
}

describe('shared atomic emergency auction pause', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('preserves exact remaining bidding milliseconds', async () => {
    const f = fixture();

    const result = await f.run('PAUSE');

    expect(result).toMatchObject({
      status: 'PAUSED',
      phase: 'BIDDING',
      remainingMs: 12345,
      livePlayerId: playerId,
      biddingEndsAt: null,
    });

    expect(f.db.auction.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        data: {
          status: 'PAUSED',
          emergencyPausedAt: new Date(NOW),
          emergencyPauseRemainingMs: 12345,
          emergencyPausePhase: 'BIDDING',
          emergencyPausePlayerId: playerId,
        },
      }));

    expect(f.db.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it('uses existing CONTROL authorization in the same transaction', async () => {
    const f = fixture();

    await f.run('PAUSE');

    expect(authorizeAuctionTransaction)
      .toHaveBeenCalledWith(
        f.tx,
        f.authenticated,
        { auctionId, permission: 'CONTROL' },
      );

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  });

  it('restores bidding deadline without charging paused time', async () => {
    const f = fixture();
    f.pausedBidding();

    const result = await f.run('RESUME');

    expect(result).toMatchObject({
      status: 'ACTIVE',
      remainingMs: 12345,
      biddingEndsAt: new Date(NOW + 12345).toISOString(),
    });

    expect(f.db.auctionPlayer.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        data: {
          biddingEndsAt: new Date(NOW + 12345),
        },
      }));

    expect(f.db.auction.updateMany)
      .toHaveBeenCalledWith(expect.objectContaining({
        data: {
          status: 'ACTIVE',
          emergencyPausedAt: null,
          emergencyPauseRemainingMs: null,
          emergencyPausePhase: null,
          emergencyPausePlayerId: null,
          preparationEndsAt: null,
        },
      }));
  });

  it('pauses the preparation timer exactly', async () => {
    const f = fixture();
    f.preparation();

    expect(await f.run('PAUSE')).toMatchObject({
      status: 'PAUSED',
      phase: 'SET_PREPARATION',
      remainingMs: 45678,
      livePlayerId: null,
    });

    expect(f.db.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it('restores the preparation deadline exactly', async () => {
    const f = fixture();
    f.pausedPreparation();

    expect(await f.run('RESUME')).toMatchObject({
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      remainingMs: 45678,
      preparationEndsAt:
        new Date(NOW + 45678).toISOString(),
    });

    expect(f.db.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects unauthorized actors before mutations', async () => {
    const f = fixture();

    vi.mocked(authorizeAuctionTransaction)
      .mockRejectedValueOnce(new Error('Authorization denied'));

    await expect(f.run('PAUSE')).rejects.toThrow();

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a non-host actor', async () => {
    const f = fixture();
    f.auction.hostUserId = 'another-user';

    await expect(f.run('PAUSE'))
      .rejects.toThrow('requires the auction host');

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects expired session authority', async () => {
    const f = fixture();

    vi.mocked(authorizeAuctionTransaction)
      .mockResolvedValueOnce({
        ...f.actor,
        sessionExpiresAt: NOW,
      });

    await expect(f.run('PAUSE'))
      .rejects.toThrow('authority expired');

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects an incorrect authorization permission', async () => {
    const f = fixture();

    vi.mocked(authorizeAuctionTransaction)
      .mockResolvedValueOnce({
        ...f.actor,
        permission: 'WATCH',
      });

    await expect(f.run('PAUSE')).rejects.toThrow();

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects an unverified actor', async () => {
    const f = fixture();

    vi.mocked(authorizeAuctionTransaction)
      .mockResolvedValueOnce({
        ...f.actor,
        emailVerified: false,
      });

    await expect(f.run('PAUSE')).rejects.toThrow();

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects duplicate pause requests', async () => {
    const f = fixture();
    f.pausedBidding();

    await expect(f.run('PAUSE')).rejects.toThrow();

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects resume when already active', async () => {
    const f = fixture();

    await expect(f.run('RESUME')).rejects.toThrow();

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects legacy paused state without emergency metadata', async () => {
    const f = fixture();
    f.auction.status = 'PAUSED';

    await expect(f.run('RESUME')).rejects.toThrow();

    expect(f.db.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects expired bidding timers', async () => {
    const f = fixture();
    f.player.biddingEndsAt = new Date(NOW);

    await expect(f.run('PAUSE')).rejects.toThrow();

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects missing bidding deadlines', async () => {
    const f = fixture();
    f.player.biddingEndsAt = null;

    await expect(f.run('PAUSE')).rejects.toThrow();
  });

  it('rejects invalid bidding timestamps', async () => {
    const f = fixture();
    f.player.biddingEndsAt = new Date(NaN);

    await expect(f.run('PAUSE')).rejects.toThrow();
  });

  it('rejects bidding duration above thirty seconds', async () => {
    const f = fixture();
    f.player.biddingEndsAt = new Date(NOW + 30001);

    await expect(f.run('PAUSE')).rejects.toThrow();
  });

  it('rejects preparation duration above sixty seconds', async () => {
    const f = fixture();
    f.preparation();
    f.auction.preparationEndsAt = new Date(NOW + 60001);

    await expect(f.run('PAUSE')).rejects.toThrow();
  });

  it('rejects multiple live players', async () => {
    const f = fixture();

    f.db.auctionPlayer.findMany.mockResolvedValue([
      f.player,
      { ...f.player, id: 'another-player' },
    ]);

    await expect(f.run('PAUSE')).rejects.toThrow();
  });

  it('rejects a live player during preparation', async () => {
    const f = fixture();
    f.preparation();

    f.db.auctionPlayer.findMany.mockResolvedValue([
      f.player,
    ]);

    await expect(f.run('PAUSE')).rejects.toThrow();
  });

  it('rejects inconsistent paused player identity', async () => {
    const f = fixture();
    f.pausedBidding();
    f.auction.emergencyPausePlayerId = 'wrong-player';

    await expect(f.run('RESUME')).rejects.toThrow();

    expect(f.db.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects corrupted persisted remaining duration', async () => {
    const f = fixture();
    f.pausedBidding();
    f.auction.emergencyPauseRemainingMs = 12346;

    await expect(f.run('RESUME')).rejects.toThrow();
  });

  it('rejects unsupported retention workflows', async () => {
    const f = fixture();
    f.auction.format = 'OFFICIAL_RETENTION';

    await expect(f.run('PAUSE')).rejects.toThrow();
  });

  it('rejects unsupported custom workflows', async () => {
    const f = fixture();
    f.auction.mode = 'CUSTOM';

    await expect(f.run('PAUSE')).rejects.toThrow();
  });

  it('rejects a failed conditional pause update', async () => {
    const f = fixture();

    f.db.auction.updateMany
      .mockResolvedValueOnce({ count: 0 });

    await expect(f.run('PAUSE'))
      .rejects.toThrow('changed during emergency pause');
  });

  it('rejects a failed conditional player resume update', async () => {
    const f = fixture();
    f.pausedBidding();

    f.db.auctionPlayer.updateMany
      .mockResolvedValueOnce({ count: 0 });

    await expect(f.run('RESUME'))
      .rejects.toThrow('Paused live player state changed');

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('propagates a failed auction resume update', async () => {
    const f = fixture();
    f.pausedBidding();

    f.db.auction.updateMany
      .mockResolvedValueOnce({ count: 0 });

    await expect(f.run('RESUME'))
      .rejects.toThrow('changed during emergency resume');
  });

  it('rejects unexpected pause metadata on active auction', async () => {
    const f = fixture();
    f.auction.emergencyPausedAt = new Date(NOW - 1000);

    await expect(f.run('PAUSE')).rejects.toThrow();

    expect(f.db.auction.updateMany)
      .not.toHaveBeenCalled();
  });
});
