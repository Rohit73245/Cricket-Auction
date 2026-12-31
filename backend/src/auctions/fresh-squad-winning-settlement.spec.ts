import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';


const { completeMaximum } = vi.hoisted(() => ({
  completeMaximum: vi.fn(),
}));

vi.mock('./shared-auction-auto-completion.js', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('./shared-auction-auto-completion.js')
    >();

  return {
    ...original,
    completeFreshSquadAtMaximum: completeMaximum,
  };
});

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


const TEAM = '30000000-0000-4000-8000-000000000001';
const BID = '40000000-0000-4000-8000-000000000001';

function winningFixture() {
  const f = fixture();

  // Preserve the original amount object throughout persistence.
  // Actual Decimal arithmetic is covered by the existing
  // transactional bid validator tests.
  const amount = Object.freeze({
    toString: () => '20000000.25',
  });

  const bid = {
    id: BID,
    auctionId: AUCTION,
    auctionPlayerId: PLAYER,
    teamId: TEAM,
    amount,
    status: 'VALID',
    createdAt: new Date(Date.now() - 5000),
  };

  const sold = {
    ...f.settledPlayer,
    status: 'SOLD',
    teamId: TEAM,
    soldPrice: amount,
  };

  const winningTeam = {
    id: TEAM,
    auctionId: AUCTION,
    remainingPurse: '99999999.75',
  };

  f.tx.bid.findFirst.mockResolvedValue(bid);
  f.tx.auctionPlayer.findUnique.mockResolvedValue(sold);
  f.tx.auctionTeam.findUnique.mockResolvedValue(winningTeam);

  return {
    ...f,
    amount,
    bid,
    sold,
    winningTeam,
  };
}

describe('Fresh Squad winning settlement behaviour', () => {
  let f: ReturnType<typeof winningFixture>;

  beforeEach(() => {
    completeMaximum.mockReset().mockResolvedValue(null);
    f = winningFixture();
  });

  it('validates the actual winning bid', async () => {
    await f.execute();

    expect(f.validatePurchase).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      f.auction,
      AUCTION,
      PLAYER,
      f.bid,
    );

    expect(f.validateUnsold).not.toHaveBeenCalled();
  });

  it('validates before deducting the purse', async () => {
    await f.execute();

    expect(
      f.validatePurchase.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.auctionTeam.updateMany.mock.invocationCallOrder[0],
    );
  });

  it('deducts only from the winning team in this auction',
    async () => {
      await f.execute();

      expect(f.tx.auctionTeam.updateMany)
        .toHaveBeenCalledExactlyOnceWith({
          where: {
            id: TEAM,
            auctionId: AUCTION,
            remainingPurse: { gte: f.amount },
          },
          data: {
            remainingPurse: { decrement: f.amount },
          },
        });
    },
  );

  it('passes the exact winning amount object to persistence',
    async () => {
      await f.execute();

      const deduction =
        f.tx.auctionTeam.updateMany.mock.calls[0][0];

      expect(deduction.data.remainingPurse.decrement)
        .toBe(f.amount);

      const sale =
        f.tx.auctionPlayer.updateMany.mock.calls[0][0];

      expect(sale.data.soldPrice).toBe(f.amount);
    },
  );

  it('persists SOLD only for the locked live player',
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
              status: 'SOLD',
              teamId: TEAM,
              soldPrice: f.amount,
              completedAt: expect.any(Date),
            }),
          }),
        );
    },
  );

  it('deducts the purse before writing SOLD', async () => {
    await f.execute();

    expect(
      f.tx.auctionTeam.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.auctionPlayer.updateMany.mock.invocationCallOrder[0],
    );
  });

  it('completes the winning squad in the same transaction',
    async () => {
      await f.execute();

      expect(completeMaximum).toHaveBeenCalledExactlyOnceWith(
        f.tx,
        AUCTION,
        TEAM,
        PLAYER,
      );
    },
  );

  it('persists SOLD before automatic squad completion',
    async () => {
      await f.execute();

      expect(
        f.tx.auctionPlayer.updateMany.mock.invocationCallOrder[0],
      ).toBeLessThan(
        completeMaximum.mock.invocationCallOrder[0],
      );
    },
  );

  it('completes the squad before evaluating lifecycle',
    async () => {
      await f.execute();

      expect(
        completeMaximum.mock.invocationCallOrder[0],
      ).toBeLessThan(
        f.lifecycle.mock.invocationCallOrder[0],
      );
    },
  );

  it('returns the persisted sale and winning team',
    async () => {
      const result = await f.execute();

      expect(result.kind).toBe('NEXT_PLAYER');
      expect(result.settledPlayer).toEqual(f.sold);
      expect(result.winningTeam).toEqual(f.winningTeam);
    },
  );

  it('does not deduct money after purchase validation failure',
    async () => {
      f.validatePurchase.mockRejectedValue(
        new Error('Purchase rejected'),
      );

      await expect(f.execute())
        .rejects.toThrow('Purchase rejected');

      expect(f.tx.auctionTeam.updateMany)
        .not.toHaveBeenCalled();

      expect(f.tx.auctionPlayer.updateMany)
        .not.toHaveBeenCalled();

      expect(completeMaximum).not.toHaveBeenCalled();
    },
  );

  it.each([0, 2])(
    'rejects invalid purse update count %s',
    async (count) => {
      f.tx.auctionTeam.updateMany.mockResolvedValue({ count });

      await expect(f.execute()).rejects.toThrow();

      expect(f.tx.auctionPlayer.updateMany)
        .not.toHaveBeenCalled();

      expect(completeMaximum).not.toHaveBeenCalled();
      expect(f.lifecycle).not.toHaveBeenCalled();
    },
  );

  it.each([0, 2])(
    'rejects invalid SOLD update count %s',
    async (count) => {
      f.tx.auctionPlayer.updateMany
        .mockResolvedValueOnce({ count });

      await expect(f.execute()).rejects.toThrow();

      expect(completeMaximum).not.toHaveBeenCalled();
      expect(f.lifecycle).not.toHaveBeenCalled();
    },
  );

  it('propagates automatic completion failure',
    async () => {
      completeMaximum.mockRejectedValue(
        new Error('Squad completion rejected'),
      );

      await expect(f.execute())
        .rejects.toThrow('Squad completion rejected');

      expect(f.lifecycle).not.toHaveBeenCalled();

      expect(f.tx.auctionPlayer.updateMany)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('propagates lifecycle failure without activating another player',
    async () => {
      f.lifecycle.mockRejectedValue(
        new Error('Lifecycle rejected'),
      );

      await expect(f.execute())
        .rejects.toThrow('Lifecycle rejected');

      expect(f.tx.auctionPlayer.updateMany)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('stops after a winning purchase enters final review',
    async () => {
      f.lifecycle.mockResolvedValue(false);

      const result = await f.execute();

      expect(result.kind).toBe('FINAL_REVIEW');
      expect(result.settledPlayer).toEqual(f.sold);

      expect(f.tx.auctionPlayer.updateMany)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('preserves the winning purchase on pool exhaustion',
    async () => {
      f.tx.auctionPlayer.findFirst.mockReset()
        .mockResolvedValueOnce(f.livePlayer)
        .mockResolvedValueOnce(null);

      const result = await f.execute();

      expect(result.kind).toBe('POOL_EXHAUSTED');
      expect(result.settledPlayer).toEqual(f.sold);
      expect(result.winningTeam).toEqual(f.winningTeam);

      expect(f.tx.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );
});
