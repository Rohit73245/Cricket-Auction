import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuctionsService } from './auctions.service.js';

const AUCTION = '10000000-0000-4000-8000-000000000001';
const PLAYER = '20000000-0000-4000-8000-000000000001';
const NEXT = '20000000-0000-4000-8000-000000000002';

function fixture() {
  const auction = {
    id: AUCTION,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'BIDDING',
    queueMode: 'ALL_PLAYERS',
    currentSetNumber: null as number | null,
    emergencyPausedAt: null as Date | null,
    emergencyPauseRemainingMs: null as number | null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    finalReviewStartedAt: null as Date | null,
    finalReviewEndsAt: null as Date | null,
  };

  const livePlayer = {
    id: PLAYER,
    auctionId: AUCTION,
    status: 'LIVE',
    setNumber: null as number | null,
    biddingStartedAt: new Date(Date.now() - 60000),
    biddingEndsAt: new Date(Date.now() - 1000),
    completedAt: null,
    teamId: null,
    soldPrice: null,
  };

  const settledPlayer = {
    ...livePlayer,
    status: 'UNSOLD',
    completedAt: new Date(),
  };

  const nextPlayer = {
    id: NEXT,
    auctionId: AUCTION,
    status: 'QUEUED',
    queueOrder: 2,
    setNumber: null as number | null,
    teamId: null,
    soldPrice: null,
    biddingStartedAt: null as Date | null,
    biddingEndsAt: null,
    completedAt: null,
  };

  const tx = {
    $queryRaw: vi.fn()
      .mockResolvedValueOnce([{ id: AUCTION }])
      .mockResolvedValueOnce([{ id: PLAYER }]),

    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },

    auctionPlayer: {
      findFirst: vi.fn()
        .mockResolvedValueOnce(livePlayer)
        .mockResolvedValueOnce(nextPlayer),

      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn().mockResolvedValue(settledPlayer),
      count: vi.fn().mockResolvedValue(0),
    },

    auctionTeam: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn(),
    },

    bid: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
  };

  const validateUnsold = vi.fn().mockResolvedValue(undefined);
  const validatePurchase = vi.fn().mockResolvedValue(undefined);
  const lifecycle = vi.fn().mockResolvedValue(true);

  // Invoke the actual private implementation without
  // constructing production services or connecting to a DB.
  const service = Object.create(AuctionsService.prototype);

  Object.assign(service, {
    validateAutomaticUnsoldSettlement: validateUnsold,
    validateAutomaticWinningPurchase: validatePurchase,
    evaluateAutomaticSettlementLifecycle: lifecycle,
  });

  const execute = () =>
    service.settleLockedFreshSquadPlayer(tx, AUCTION, PLAYER);

  return {
    auction,
    livePlayer,
    settledPlayer,
    nextPlayer,
    tx,
    validateUnsold,
    validatePurchase,
    lifecycle,
    execute,
  };
}

describe('Fresh Squad settlement behaviour', () => {
  let f: ReturnType<typeof fixture>;

  beforeEach(() => {
    f = fixture();
  });

  it('rejects a missing locked auction', async () => {
    f.tx.$queryRaw.mockReset().mockResolvedValue([]);

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([
    ['format', 'OFFICIAL_RETENTION'],
    ['format', null],
    ['mode', 'CUSTOM'],
    ['status', 'PAUSED'],
    ['status', 'COMPLETED'],
    ['phase', 'SET_PREPARATION'],
    ['phase', 'FINAL_REVIEW'],
    ['emergencyPausedAt', new Date()],
    ['emergencyPauseRemainingMs', 5000],
    ['emergencyPausePhase', 'BIDDING'],
    ['emergencyPausePlayerId', PLAYER],
    ['finalReviewStartedAt', new Date()],
    ['finalReviewEndsAt', new Date()],
  ])('rejects invalid auction state: %s = %s',
    async (field, value) => {
      Object.assign(f.auction, { [field]: value });

      await expect(f.execute()).rejects.toThrow();

      expect(f.tx.auctionPlayer.updateMany)
        .not.toHaveBeenCalled();

      expect(f.tx.auctionTeam.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects a missing locked player', async () => {
    f.tx.$queryRaw.mockReset()
      .mockResolvedValueOnce([{ id: AUCTION }])
      .mockResolvedValueOnce([]);

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it('does nothing when the expired live row no longer exists',
    async () => {
      f.tx.auctionPlayer.findFirst.mockReset()
        .mockResolvedValue(null);

      await expect(f.execute()).resolves.toBeNull();

      expect(f.tx.bid.findFirst).not.toHaveBeenCalled();
      expect(f.tx.auctionPlayer.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects a live player from the wrong set', async () => {
    f.auction.currentSetNumber = 2;
    f.livePlayer.setNumber = 1;

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it('selects the highest valid bid deterministically', async () => {
    await f.execute();

    expect(f.tx.bid.findFirst).toHaveBeenCalledWith({
      where: {
        auctionId: AUCTION,
        auctionPlayerId: PLAYER,
        status: 'VALID',
      },
      orderBy: [
        { amount: 'desc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
    });
  });

  it('validates an UNSOLD settlement before persisting it',
    async () => {
      await f.execute();

      expect(f.validateUnsold).toHaveBeenCalledWith(
        f.tx,
        f.auction,
        AUCTION,
        PLAYER,
      );

      expect(
        f.validateUnsold.mock.invocationCallOrder[0],
      ).toBeLessThan(
        f.tx.auctionPlayer.updateMany.mock.invocationCallOrder[0],
      );
    },
  );

  it('propagates settlement validation failure without writing',
    async () => {
      f.validateUnsold.mockRejectedValue(
        new Error('Validation rejected'),
      );

      await expect(f.execute())
        .rejects.toThrow('Validation rejected');

      expect(f.tx.auctionPlayer.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('persists UNSOLD without deducting any team purse',
    async () => {
      await f.execute();

      expect(f.tx.auctionPlayer.updateMany)
        .toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            where: expect.objectContaining({
              id: PLAYER,
              auctionId: AUCTION,
              status: 'LIVE',
            }),
            data: expect.objectContaining({
              status: 'UNSOLD',
              teamId: null,
              soldPrice: null,
              completedAt: expect.any(Date),
            }),
          }),
        );

      expect(f.tx.auctionTeam.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects an unsuccessful UNSOLD compare-and-set',
    async () => {
      f.tx.auctionPlayer.updateMany.mockResolvedValueOnce({
        count: 0,
      });

      await expect(f.execute()).rejects.toThrow();

      expect(f.lifecycle).not.toHaveBeenCalled();
    },
  );

  it('rejects a missing settled result', async () => {
    f.tx.auctionPlayer.findUnique.mockResolvedValue(null);

    await expect(f.execute()).rejects.toThrow();

    expect(f.lifecycle).not.toHaveBeenCalled();
  });

  it('stops progression when final review is entered', async () => {
    f.lifecycle.mockResolvedValue(false);

    const result = await f.execute();

    expect(result.kind).toBe('FINAL_REVIEW');

    expect(f.tx.auctionPlayer.findFirst)
      .toHaveBeenCalledTimes(1);

    expect(f.tx.auctionPlayer.updateMany)
      .toHaveBeenCalledTimes(1);
  });

  it('rejects another remaining live player', async () => {
    f.tx.auctionPlayer.count.mockResolvedValue(1);

    await expect(f.execute()).rejects.toThrow(
      'Unexpected live player after settlement.',
    );

    expect(f.tx.auctionPlayer.updateMany)
      .toHaveBeenCalledTimes(1);
  });

  it('returns pool exhaustion without closing the auction',
    async () => {
      f.tx.auctionPlayer.findFirst.mockReset()
        .mockResolvedValueOnce(f.livePlayer)
        .mockResolvedValueOnce(null);

      const result = await f.execute();

      expect(result.kind).toBe('POOL_EXHAUSTED');
      expect(result.settledPlayer).toEqual(f.settledPlayer);

      expect(f.tx.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects a non-pristine queued player', async () => {
    f.nextPlayer.biddingStartedAt = new Date();

    await expect(f.execute()).rejects.toThrow(
      'Next queued player is not pristine.',
    );
  });

  it('activates the next queued player with a 15-second timer',
    async () => {
      const result = await f.execute();

      expect(result.kind).toBe('NEXT_PLAYER');
      expect(result.nextPlayerId).toBe(NEXT);

      const activation =
        f.tx.auctionPlayer.updateMany.mock.calls[1][0];

      expect(activation.where).toMatchObject({
        id: NEXT,
        auctionId: AUCTION,
        status: 'QUEUED',
      });

      expect(activation.data.status).toBe('LIVE');

      expect(
        activation.data.biddingEndsAt.getTime() -
        activation.data.biddingStartedAt.getTime(),
      ).toBe(15000);
    },
  );

  it('rejects unsuccessful next-player activation', async () => {
    f.tx.auctionPlayer.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(f.execute()).rejects.toThrow(
      'Could not activate next player.',
    );
  });

  it('enters preparation when the next set begins', async () => {
    f.auction.queueMode = 'SET_WISE';
    f.auction.currentSetNumber = 1;
    f.livePlayer.setNumber = 1;
    f.nextPlayer.setNumber = 2;

    const before = Date.now();
    const result = await f.execute();
    const after = Date.now();

    expect(result.kind).toBe('SET_PREPARATION');

    const update = f.tx.auction.updateMany.mock.calls[0][0];

    expect(update.data).toMatchObject({
      phase: 'SET_PREPARATION',
      currentSetNumber: 2,
    });

    const deadline = update.data.setPreparationEndsAt.getTime();

    expect(deadline).toBeGreaterThanOrEqual(before + 60000);
    expect(deadline).toBeLessThanOrEqual(after + 60000);

    expect(f.tx.auctionPlayer.updateMany)
      .toHaveBeenCalledTimes(1);
  });

  it('rejects unsuccessful set preparation persistence',
    async () => {
      f.auction.queueMode = 'SET_WISE';
      f.auction.currentSetNumber = 1;
      f.livePlayer.setNumber = 1;
      f.nextPlayer.setNumber = 2;

      f.tx.auction.updateMany.mockResolvedValue({ count: 0 });

      await expect(f.execute()).rejects.toThrow(
        'Could not enter set preparation.',
      );
    },
  );
});
