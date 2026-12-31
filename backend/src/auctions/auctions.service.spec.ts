import { describe, it, expect, vi } from 'vitest';
import { AuctionsService } from './auctions.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

function setup(initializedTeams: string[] = []) {
  const auction = {
    id: 'test-auction',
    format: null,
    status: 'DRAFT',
    mode: 'EXISTING_LEAGUE',
    leagueId: 'IPL',
    season: '2026',
    selectedTeams: ['MI', 'CSK'],
    leagueRulesId: 'test-rules',
    bidIncrements: {
      mode: 'FIXED_EXACT',
      tiers: [
        { below: 10000000, increment: 500000 },
        { below: 20000000, increment: 1000000 },
        { below: 100000000, increment: 2000000 },
      ],
      aboveLastTier: {
        mode: 'FIXED',
        increment: 2500000,
      },
    },
    leagueRules: {
      verified: true,
      leagueId: 'IPL',
      teamPurse: 1250000000,
    },
  };

  const prisma = {
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      update: vi.fn().mockResolvedValue(auction),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue(
        initializedTeams.map(teamCode => ({ teamCode })),
      ),
    },
    auctionPlayer: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    bid: {
      count: vi.fn().mockResolvedValue(0),
    },
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([]),
    $transaction: vi.fn(),
  };

  prisma.$transaction.mockImplementation(
    async callback => callback(prisma),
  );

  const gateway = { emitAuctionStatus: vi.fn() };
  const service = new AuctionsService(prisma as any, gateway as any);

  const select = (selectedTeams: string[]) =>
    service.updateLeagueSelection('test-auction', {
      leagueId: 'IPL',
      season: '2026',
      selectedTeams,
    });

  return { service, prisma, select, gateway };
}

describe('Auction setup validation', () => {
  it('rejects invalid team codes', async () => {
    const { select } = setup();
    await expect(select(['MI', 'ABC']))
      .rejects.toThrow('Invalid team selected');
  });

  it('rejects duplicate teams', async () => {
    const { select } = setup();
    await expect(select(['MI', 'MI']))
      .rejects.toThrow('Duplicate teams');
  });

  it('requires at least two teams', async () => {
    const { select } = setup();
    await expect(select(['MI']))
      .rejects.toThrow('at least two');
  });

  it('accepts valid teams', async () => {
    const { select, prisma } = setup();
    await select(['MI', 'CSK']);
    expect(prisma.auction.update).toHaveBeenCalledOnce();
  });

  it('rejects changes to initialized teams', async () => {
    const { select } = setup(['MI', 'CSK']);
    await expect(select(['MI', 'RCB']))
      .rejects.toThrow('cannot be changed after initialization');
  });

  it('accepts the same initialized teams in another order', async () => {
    const { select, prisma } = setup(['MI', 'CSK']);
    await select(['CSK', 'MI']);
    expect(prisma.auction.update).toHaveBeenCalledOnce();
  });

  it('rejects starting without a bidding snapshot', async () => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);

    const auction = await prisma.auction.findUnique();

    prisma.auction.findUnique.mockResolvedValue({
      ...auction,
      bidIncrements: null,
    } as any);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Bidding configuration must be attached');

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it('rechecks the bidding snapshot inside the transaction', async () => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);

    const auction = await prisma.auction.findUnique();

    prisma.auction.findUnique
      .mockResolvedValueOnce(auction)
      .mockResolvedValueOnce({
        ...auction,
        bidIncrements: null,
      } as any);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Bidding configuration must be attached');

    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it('prevents starting an empty auction', async () => {
    const { service, prisma } = setup(['MI', 'CSK']);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Add at least one player');

    expect(prisma.auction.update).not.toHaveBeenCalled();
  });

  it('activates a valid auction and emits its status', async () => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);

    const active = {
      id: 'test-auction',
      status: 'ACTIVE',
      phase: 'IDLE',
    };

    prisma.auctionPlayer.count.mockResolvedValue(3);
    prisma.auction.update.mockResolvedValue(active);

    const result = await service.startAuction('test-auction');

    expect(result.status).toBe('ACTIVE');

    expect(prisma.auction.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'test-auction', status: 'DRAFT' },
        data: { status: 'ACTIVE' },
      }),
    );

    expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
    expect(gateway.emitAuctionStatus).toHaveBeenCalledWith(
      'test-auction',
      { status: 'ACTIVE', phase: 'IDLE', auction: active },
    );
  });
});


describe('Auction queue finalization', () => {
  function finalizationSetup() {
    const context = setup(['MI', 'CSK']);
    const { prisma } = context;

    const queue = [
      {
        id: 'official-a',
        playerId: 'player-a',
        queueOrder: 1,
        status: 'QUEUED',
        setNumber: 1,
        officialSerial: 20,
        setAssignmentSource: 'OFFICIAL',
        player: { name: 'Adam' },
      },
      {
        id: 'retained-b',
        playerId: 'player-b',
        queueOrder: 2,
        status: 'QUEUED',
        setNumber: 1,
        officialSerial: null,
        setAssignmentSource: 'MOCK_RETAINED',
        player: { name: 'Ben' },
      },
      {
        id: 'official-c',
        playerId: 'player-c',
        queueOrder: 3,
        status: 'QUEUED',
        setNumber: 1,
        officialSerial: 10,
        setAssignmentSource: 'OFFICIAL',
        player: { name: 'Chris' },
      },
    ];

    prisma.auctionPlayer.count.mockResolvedValue(3);
    prisma.auctionPlayer.findMany.mockResolvedValue(queue);
    prisma.auctionPlayer.updateMany.mockResolvedValue({ count: 3 });
    prisma.$executeRaw.mockResolvedValue(3);

    return { ...context, queue };
  }


  describe('Auction activation set metadata protection', () => {
    it.each([0, 1, 2])(
      'rejects missing set metadata at queue index %s',
      async index => {
        const { service, prisma, gateway, queue } =
          finalizationSetup();

        Object.assign(queue[index], { setNumber: null });

        const original = structuredClone(queue);

        await expect(service.startAuction('test-auction'))
          .rejects.toMatchObject({
            status: 400,
            message: expect.stringContaining(
              'missing auction set metadata',
            ),
          });

        expect(prisma.$queryRaw).toHaveBeenCalledOnce();
        expect(prisma.$executeRaw).toHaveBeenCalledOnce();
        expect(prisma.bid.count).not.toHaveBeenCalled();
        expect(prisma.auctionPlayer.updateMany)
          .not.toHaveBeenCalled();
        expect(prisma.auction.update).not.toHaveBeenCalled();
        expect(gateway.emitAuctionStatus)
          .not.toHaveBeenCalled();

        expect(queue).toEqual(original);
      },
    );

    it.each([0, -1, -10, 1.5, NaN, Infinity])(
      'rejects invalid set number %s',
      async setNumber => {
        const { service, prisma, gateway, queue } =
          finalizationSetup();

        queue[0].setNumber = setNumber;

        await expect(service.startAuction('test-auction'))
          .rejects.toMatchObject({
            status: 400,
            message: expect.stringContaining(
              'Auction set numbers must be positive integers',
            ),
          });

        expect(prisma.$queryRaw).toHaveBeenCalledOnce();
        expect(prisma.$executeRaw).toHaveBeenCalledOnce();
        expect(prisma.bid.count).not.toHaveBeenCalled();
        expect(prisma.auctionPlayer.updateMany)
          .not.toHaveBeenCalled();
        expect(prisma.auction.update).not.toHaveBeenCalled();
        expect(gateway.emitAuctionStatus)
          .not.toHaveBeenCalled();
      },
    );

    it('preserves an entirely unassigned legacy queue', async () => {
      const { service, prisma, gateway, queue } =
        finalizationSetup();

      const legacyQueue = queue.map(player => ({
        ...player,
        setNumber: null,
        officialSerial: null,
        setAssignmentSource: null,
      }));

      const original = structuredClone(legacyQueue);

      prisma.auctionPlayer.findMany
        .mockResolvedValue(legacyQueue);

      await service.startAuction('test-auction');

      expect(prisma.auction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: 'ACTIVE' },
        }),
      );

      expect(prisma.auctionPlayer.updateMany)
        .not.toHaveBeenCalled();

      expect(prisma.$executeRaw).toHaveBeenCalledOnce();
      expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
      expect(legacyQueue).toEqual(original);
    });

    it('accepts valid non-consecutive set numbers', async () => {
      const { service, prisma, gateway, queue } =
        finalizationSetup();

      queue[0].setNumber = 12;
      queue[1].setNumber = 4;
      queue[2].setNumber = 8;

      await service.startAuction('test-auction');

      expect(prisma.auction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'ACTIVE',
            phase: 'SET_PREPARATION',
            currentSetNumber: 4,
            preparationEndsAt: expect.any(Date),
          }),
        }),
      );

      expect(prisma.$executeRaw.mock.calls[1][1])
        .toEqual(['retained-b', 'official-c', 'official-a']);

      expect(prisma.$executeRaw.mock.calls[1][2])
        .toEqual([1, 2, 3]);

      expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
    });

    it('allows activation after missing metadata is corrected', async () => {
      const { service, prisma, gateway, queue } =
        finalizationSetup();

      Object.assign(queue[0], { setNumber: null });

      await expect(service.startAuction('test-auction'))
        .rejects.toThrow('missing auction set metadata');

      expect(prisma.auction.update).not.toHaveBeenCalled();
      expect(gateway.emitAuctionStatus)
        .not.toHaveBeenCalled();

      queue[0].setNumber = 1;

      await service.startAuction('test-auction');

      expect(prisma.auction.update).toHaveBeenCalledOnce();

      expect(prisma.auction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'ACTIVE',
            phase: 'SET_PREPARATION',
            currentSetNumber: 1,
          }),
        }),
      );

      expect(prisma.auctionPlayer.updateMany)
        .toHaveBeenCalledOnce();

      expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
    });
  });

  it('initializes first-set preparation with an exact 60-second deadline', async () => {
    vi.useFakeTimers();

    try {
      const now = new Date('2026-12-04T10:00:00Z');
      vi.setSystemTime(now);

      const { service, prisma } = finalizationSetup();

      await service.startAuction('test-auction');

      expect(prisma.auction.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'test-auction', status: 'DRAFT' },
          data: {
            status: 'ACTIVE',
            phase: 'SET_PREPARATION',
            currentSetNumber: 1,
            preparationEndsAt: new Date(now.getTime() + 60_000),
          },
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the first finalized set rather than hardcoding set one', async () => {
    const { service, prisma, queue } = finalizationSetup();

    queue[0].setNumber = 9;
    queue[1].setNumber = 7;
    queue[2].setNumber = 4;

    await service.startAuction('test-auction');

    expect(prisma.auction.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          phase: 'SET_PREPARATION',
          currentSetNumber: 4,
        }),
      }),
    );
  });

  it('does not activate players during first-set preparation', async () => {
    const { service, prisma, queue } = finalizationSetup();

    await service.startAuction('test-auction');

    expect(queue.every(player => player.status === 'QUEUED'))
      .toBe(true);

    expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledTimes(1);

    expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledWith({
      where: { auctionId: 'test-auction' },
      data: { queueOrder: { increment: 3 } },
    });

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('preserves legacy activation without a preparation timer', async () => {
    const { service, prisma, queue } = finalizationSetup();

    prisma.auctionPlayer.findMany.mockResolvedValue(
      queue.map(player => ({
        ...player,
        setNumber: null,
        officialSerial: null,
        setAssignmentSource: null,
      })),
    );

    await service.startAuction('test-auction');

    expect(prisma.auction.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'ACTIVE' },
      }),
    );
  });

  it('does not initialize set preparation for Custom auctions', async () => {
    const { service, prisma } = finalizationSetup();

    const auction = await prisma.auction.findUnique();

    prisma.auction.findUnique.mockResolvedValue({
      ...auction,
      mode: 'CUSTOM',
    } as any);

    await service.startAuction('test-auction');

    expect(prisma.auctionPlayer.findMany).not.toHaveBeenCalled();

    expect(prisma.auction.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'ACTIVE' },
      }),
    );
  });

  it('broadcasts preparation state only after transaction completion', async () => {
    const { service, prisma, gateway } = finalizationSetup();

    let transactionCompleted = false;

    prisma.$transaction.mockImplementation(async callback => {
      const result = await callback(prisma);

      expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();

      transactionCompleted = true;

      return result;
    });

    prisma.auction.update.mockImplementation(async (args: any) => ({
      id: 'test-auction',
      ...args.data,
    }));

    gateway.emitAuctionStatus.mockImplementation(() => {
      expect(transactionCompleted).toBe(true);
    });

    const result = await service.startAuction('test-auction');

    expect(result).toMatchObject({
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      currentSetNumber: 1,
      preparationEndsAt: expect.any(Date),
    });

    expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();

    expect(gateway.emitAuctionStatus).toHaveBeenCalledWith(
      'test-auction',
      {
        status: 'ACTIVE',
        phase: 'SET_PREPARATION',
        auction: result,
      },
    );
  });

  it('does not reset preparation when an active auction is started again', async () => {
    const { service, prisma, gateway } = finalizationSetup();

    const auction = await prisma.auction.findUnique();

    const deadline = new Date(Date.now() + 45_000);

    prisma.auction.findUnique.mockResolvedValue({
      ...auction,
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      currentSetNumber: 1,
      preparationEndsAt: deadline,
    } as any);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Only draft auctions');

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it('persists finalized positions before activating', async () => {
    const { service, prisma, gateway } = finalizationSetup();

    await service.startAuction('test-auction');

    expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledWith({
      where: { auctionId: 'test-auction' },
      data: { queueOrder: { increment: 3 } },
    });

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);

    expect(prisma.$executeRaw.mock.calls[0][0][0])
      .toBe("SET LOCAL lock_timeout = '3s'");

    expect(prisma.$executeRaw.mock.invocationCallOrder[0])
      .toBeLessThan(prisma.$queryRaw.mock.invocationCallOrder[0]);

    const args = prisma.$executeRaw.mock.calls[1];

    expect(args[1]).toEqual([
      'retained-b', 'official-c', 'official-a',
    ]);

    expect(args[2]).toEqual([1, 2, 3]);

    expect(prisma.auctionPlayer.updateMany.mock.invocationCallOrder[0])
      .toBeLessThan(prisma.$executeRaw.mock.invocationCallOrder[1]);

    expect(prisma.$executeRaw.mock.invocationCallOrder[1])
      .toBeLessThan(prisma.auction.update.mock.invocationCallOrder[0]);

    expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
  });

  it('rejects missing official serial snapshots', async () => {
    const { service, prisma, gateway, queue } = finalizationSetup();

    queue[0].officialSerial = null;

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Official serial snapshots are missing');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it('protects processed player records', async () => {
    const { service, prisma, queue } = finalizationSetup();

    queue[0].status = 'SOLD';

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Processed player records');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it('rejects finalization when bids exist', async () => {
    const { service, prisma } = finalizationSetup();

    prisma.bid.count.mockResolvedValue(1);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('after bidding');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it('prevents activation when batch persistence is incomplete', async () => {
    const { service, prisma, gateway } = finalizationSetup();

    prisma.$executeRaw.mockResolvedValue(2);

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('finalization was incomplete');

    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it('does not reorder legacy queues without sets', async () => {
    const { service, prisma, queue } = finalizationSetup();

    prisma.auctionPlayer.findMany.mockResolvedValue(
      queue.map(p => ({
        ...p,
        setNumber: null,
        officialSerial: null,
        setAssignmentSource: null,
      })),
    );

    await service.startAuction('test-auction');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).toHaveBeenCalledOnce();

    expect(prisma.$executeRaw.mock.calls[0][0][0])
      .toBe("SET LOCAL lock_timeout = '3s'");

    expect(prisma.auction.update).toHaveBeenCalledOnce();
  });

  it('does not finalize an already active auction', async () => {
    const { service, prisma } = finalizationSetup();

    const auction = await prisma.auction.findUnique();

    prisma.auction.findUnique.mockResolvedValue({
      ...auction,
      status: 'ACTIVE',
    });

    await expect(service.startAuction('test-auction'))
      .rejects.toThrow('Only draft auctions');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('Auction activation lock timeout', () => {

  it.each([
    { code: '55P03' },
    {
      driverAdapterError: {
        cause: { originalCode: '55P03' },
      },
    },
  ])('returns HTTP 409 for lock timeout: %j', async meta => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);
    const { Prisma } = await import(
      '../../generated/prisma/client.js'
    );

    prisma.$queryRaw.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Lock timeout',
        {
          code: 'P2010',
          clientVersion: '7.10.1',
          meta,
        },
      ),
    );

    await expect(service.startAuction('test-auction'))
      .rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('auction is busy'),
      });

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it.each([
    { code: '23505' },
    {
      driverAdapterError: {
        cause: { originalCode: '42601' },
      },
    },
  ])('preserves unrelated database errors: %j', async meta => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);
    const { Prisma } = await import(
      '../../generated/prisma/client.js'
    );

    const error = new Prisma.PrismaClientKnownRequestError(
      'Unrelated database error',
      {
        code: 'P2010',
        clientVersion: '7.10.1',
        meta,
      },
    );

    prisma.$queryRaw.mockRejectedValueOnce(error);

    await expect(service.startAuction('test-auction'))
      .rejects.toBe(error);

    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

  it('preserves unexpected transaction errors', async () => {
    const { service, prisma, gateway } = setup(['MI', 'CSK']);
    const error = new Error('Unexpected database error');

    prisma.$transaction.mockRejectedValueOnce(error);

    await expect(service.startAuction('test-auction'))
      .rejects.toBe(error);

    expect(prisma.auction.update).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
  });

});

describe('Player pool selection', () => {
  const a = '00000000-0000-4000-8000-000000000001';
  const b = '00000000-0000-4000-8000-000000000002';
  const c = '00000000-0000-4000-8000-000000000003';

  function poolSetup(status = 'DRAFT', mode = 'EXISTING_LEAGUE') {
    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          format: null,
          status, mode, leagueId: 'IPL', season: '2026',
        }),
      },
      leagueAuctionPlayer: {
        findMany: vi.fn().mockImplementation(async ({ where }) =>
          [
            { playerId: a, basePrice: 20000000 },
            { playerId: b, basePrice: 5000000 },
          ].filter(p => where.playerId.in.includes(p.playerId))
        ),
      },
      auctionPlayer: {
        count: vi.fn().mockResolvedValue(0),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      bid: {
        count: vi.fn().mockResolvedValue(0),
      },
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([]),
    $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const service = new AuctionsService(prisma as any, {} as any);
    const save = (ids: string[]) =>
      service.savePlayerPool('test-auction', ids);

    return { prisma, save };
  }

  it('returns HTTP 409 for serialization conflicts', async () => {
    const { save, prisma } = poolSetup();

    const { Prisma } = await import(
      '../../generated/prisma/client.js'
    );

    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Transaction conflict',
        {
          code: 'P2034',
          clientVersion: '7.10.1',
        },
      ),
    );

    await expect(save([a])).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Refresh and try again'),
    });

    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  it.each([
    { code: '40001' },
    {
      driverAdapterError: {
        cause: {
          originalCode: '40001',
          kind: 'TransactionWriteConflict',
        },
      },
    },
  ])('returns HTTP 409 for raw serialization errors: %j', async meta => {
    const { save, prisma } = poolSetup();
    const { Prisma } = await import(
      '../../generated/prisma/client.js'
    );

    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Raw query serialization failure',
        {
          code: 'P2010',
          clientVersion: '7.10.1',
          meta,
        },
      ),
    );

    await expect(save([a])).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Refresh and try again'),
    });
  });

  it.each([
    { code: '23505' },
    {
      driverAdapterError: {
        cause: { originalCode: '42601' },
      },
    },
  ])('preserves unrelated raw query errors: %j', async meta => {
    const { save, prisma } = poolSetup();
    const { Prisma } = await import(
      '../../generated/prisma/client.js'
    );

    const error = new Prisma.PrismaClientKnownRequestError(
      'Unrelated raw query error',
      {
        code: 'P2010',
        clientVersion: '7.10.1',
        meta,
      },
    );

    prisma.$transaction.mockRejectedValueOnce(error);

    await expect(save([a])).rejects.toBe(error);
  });

  it('preserves unexpected transaction errors', async () => {
    const { save, prisma } = poolSetup();

    const error = new Error('Unexpected database error');

    prisma.$transaction.mockRejectedValueOnce(error);

    await expect(save([a])).rejects.toBe(error);
  });

  it('accepts all eligible players', async () => {
    const { save } = poolSetup();
    expect((await save([a, b])).selectedCount).toBe(2);
  });

  it('allows manual player exclusion', async () => {
    const { save } = poolSetup();
    expect((await save([a])).selectedCount).toBe(1);
  });

  it('allows restoring excluded players', async () => {
    const { save } = poolSetup();
    await save([a]);
    expect((await save([a, b])).selectedCount).toBe(2);
  });

  it('rejects duplicate players', async () => {
    const { save } = poolSetup();
    await expect(save([a, a])).rejects.toThrow('Duplicate');
  });

  it('rejects an empty selection', async () => {
    const { save } = poolSetup();
    await expect(save([])).rejects.toThrow('at least one');
  });

  it('rejects invalid player IDs', async () => {
    const { save } = poolSetup();
    await expect(save(['invalid'])).rejects.toThrow('valid player');
  });

  it('rejects ineligible players without deleting the queue', async () => {
    const { save, prisma } = poolSetup();
    await expect(save([a, c])).rejects.toThrow('ineligible');
    expect(prisma.auctionPlayer.deleteMany).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.createMany).not.toHaveBeenCalled();
  });

  it('rejects changes to an active auction', async () => {
    const { save } = poolSetup('ACTIVE');
    await expect(save([a])).rejects.toThrow('before the auction starts');
  });

  it('rejects Existing League pool selection in Custom mode', async () => {
    const { save } = poolSetup('DRAFT', 'CUSTOM');
    await expect(save([a])).rejects.toThrow('Existing League');
  });

  it('accepts eligible players without statistics', async () => {
    const { save } = poolSetup();
    expect((await save([a])).selectedCount).toBe(1);
  });

  it('preserves season prices and selected queue order', async () => {
    const { save, prisma } = poolSetup();
    await save([b, a]);

    expect(prisma.auctionPlayer.createMany).toHaveBeenCalledWith({
      data: [
        {
          auctionId: 'test-auction', playerId: b,
          queueOrder: 1, status: 'QUEUED', basePrice: 5000000,
        },
        {
          auctionId: 'test-auction', playerId: a,
          queueOrder: 2, status: 'QUEUED', basePrice: 20000000,
        },
      ],
    });
  });

  it('generates a set-wise queue regardless of selection order', async () => {
    const { save, prisma } = poolSetup();

    prisma.leagueAuctionPlayer.findMany.mockResolvedValue([
      {
        playerId: a, basePrice: 20000000,
        setNumber: 2, setCode: 'AL1',
        officialSerial: 7,
        setAssignmentSource: 'OFFICIAL',
      },
      {
        playerId: b, basePrice: 5000000,
        setNumber: 1, setCode: 'BA1',
        officialSerial: null,
        setAssignmentSource: 'MOCK_RETAINED',
      },
    ] as any);

    await save([a, b]);

    expect(prisma.auctionPlayer.createMany).toHaveBeenCalledWith({
      data: [
        {
          auctionId: 'test-auction', playerId: b,
          queueOrder: 1, status: 'QUEUED',
          basePrice: 5000000,
          setNumber: 1, setCode: 'BA1',
          setAssignmentSource: 'MOCK_RETAINED',
          officialSerial: null,
        },
        {
          auctionId: 'test-auction', playerId: a,
          queueOrder: 2, status: 'QUEUED',
          basePrice: 20000000,
          setNumber: 2, setCode: 'AL1',
          setAssignmentSource: 'OFFICIAL',
          officialSerial: 7,
        },
      ],
    });
  });

  it('places retained players before official players in the same set', async () => {
    const { save, prisma } = poolSetup();

    prisma.leagueAuctionPlayer.findMany.mockResolvedValue([
      {
        playerId: a, basePrice: 20000000,
        setNumber: 1, setCode: 'BA1',
        officialSerial: null,
        setAssignmentSource: 'MOCK_RETAINED',
      },
      {
        playerId: b, basePrice: 5000000,
        setNumber: 1, setCode: 'BA1',
        officialSerial: 3,
        setAssignmentSource: 'OFFICIAL',
      },
    ] as any);

    await save([a, b]);

    const rows: Prisma.AuctionPlayerCreateManyInput[] =
      prisma.auctionPlayer.createMany.mock.calls[0][0].data;

    expect(rows.map(p => p.playerId)).toEqual([a, b]);
    expect(rows.map(p => p.queueOrder)).toEqual([1, 2]);
  });

  it('preserves mock adjustment metadata in the auction snapshot', async () => {
    const { save, prisma } = poolSetup();

    prisma.leagueAuctionPlayer.findMany.mockResolvedValue([
      {
        playerId: a, basePrice: 3000000,
        officialSerial: 360,
        officialSetNumber: 31,
        officialSetCode: 'UBA4',
        setNumber: 30, setCode: 'UBA4',
        setAssignmentSource: 'MOCK_ADJUSTMENT',
      },
    ] as any);

    await save([a]);

    expect(prisma.auctionPlayer.createMany).toHaveBeenCalledWith({
      data: [
        {
          auctionId: 'test-auction', playerId: a,
          queueOrder: 1, status: 'QUEUED',
          basePrice: 3000000,
          setNumber: 30, setCode: 'UBA4',
          setAssignmentSource: 'MOCK_ADJUSTMENT',
          officialSerial: 360,
        },
      ],
    });
  });

  it('does not exclude players without set metadata', async () => {
    const { save, prisma } = poolSetup();

    prisma.leagueAuctionPlayer.findMany.mockResolvedValue([
      { playerId: a, basePrice: 20000000 },
      {
        playerId: b, basePrice: 5000000,
        setNumber: 1, setCode: 'BA1',
        officialSerial: 1,
        setAssignmentSource: 'OFFICIAL',
      },
    ] as any);

    expect((await save([a, b])).selectedCount).toBe(2);

    const rows: Prisma.AuctionPlayerCreateManyInput[] =
      prisma.auctionPlayer.createMany.mock.calls[0][0].data;

    expect(rows.map(p => p.playerId)).toEqual([b, a]);
    expect(rows[1].basePrice).toBe(20000000);
  });

  it('protects processed player records', async () => {
    const { save, prisma } = poolSetup();
    prisma.auctionPlayer.count.mockResolvedValue(1);
    await expect(save([a])).rejects.toThrow('Processed');
    expect(prisma.auctionPlayer.deleteMany).not.toHaveBeenCalled();
  });

  it('protects auctions with existing bids', async () => {
    const { save, prisma } = poolSetup();
    prisma.bid.count.mockResolvedValue(1);
    await expect(save([a])).rejects.toThrow('after bidding');
    expect(prisma.auctionPlayer.deleteMany).not.toHaveBeenCalled();
  });
});

describe('Auction-specific opening bid price', () => {

  it.each([
    'IDLE',
    'SET_PREPARATION',
    'UNSOLD_NOMINATION',
    'FINISHED',
  ])('rejects bids during %s phase', async phase => {
    const { bid, prisma, gateway } = bidSetup(5000000, 5000000);

    prisma.auction.findUnique.mockResolvedValue({
      format: null,
      status: 'ACTIVE',
      phase,
    } as any);

    await expect(bid(5000000))
      .rejects.toThrow('BIDDING phase');

    expect(prisma.auctionPlayer.findFirst).not.toHaveBeenCalled();
    expect(prisma.bid.create).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
    expect(gateway.emitBid).not.toHaveBeenCalled();
  });

  function bidSetup(masterPrice: number, auctionPrice: number) {
    const player = {
      id: 'auction-player',
      status: 'LIVE',
      basePrice: auctionPrice,
      biddingEndsAt: new Date(Date.now() + 30000),
      player: {
        id: 'master-player',
        basePrice: masterPrice,
      },
    };

    const team = {
      id: 'test-team',
      remainingPurse: 1250000000,
    };

    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          format: null,
          id: 'test-auction',
          status: 'ACTIVE',
          phase: 'BIDDING',
          bidIncrements: {
            mode: 'FIXED_EXACT',
            tiers: [
              { below: 10000000, increment: 500000 },
              { below: 20000000, increment: 1000000 },
              { below: 100000000, increment: 2000000 },
            ],
            aboveLastTier: {
              mode: 'FIXED',
              increment: 2500000,
            },
          },
        }),
      },
      auctionPlayer: {
        findFirst: vi.fn().mockResolvedValue(player),
        update: vi.fn().mockResolvedValue(player),
      },
      auctionTeam: {
        findFirst: vi.fn().mockResolvedValue(team),
      },
      bid: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          ...data,
          team,
        })),
      },
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ id: player.id }]),
      $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const gateway = { emitBid: vi.fn() };
    const service = new AuctionsService(prisma as any, gateway as any);

    const bid = (amount: number) =>
      service.placeBid('test-auction', {
        teamId: team.id,
        amount,
      });

    return { bid, prisma, gateway };
  }

  it.each([
    [5000000, 5500000],
    [9500000, 10000000],
    [10000000, 11000000],
    [19000000, 20000000],
    [20000000, 22000000],
    [50000000, 52000000],
    [98000000, 100000000],
    [100000000, 102500000],
    [200000000, 202500000],
    [250000000, 252500000],
  ])('accepts exact next bid from %i to %i', async (current, next) => {
    const { bid, prisma } = bidSetup(5000000, 5000000);

    prisma.bid.findFirst.mockResolvedValue({
      amount: current,
      teamId: 'previous-team',
    } as any);

    expect(Number((await bid(next)).bid.amount)).toBe(next);
  });

  it.each([102000000, 103000000, 105000000])(
    'rejects incorrect high-value bid %i without side effects',
    async amount => {
      const { bid, prisma, gateway } = bidSetup(5000000, 5000000);

      prisma.bid.findFirst.mockResolvedValue({
        amount: 100000000,
        teamId: 'previous-team',
      } as any);

      await expect(bid(amount)).rejects.toThrow('102500000');

      expect(prisma.bid.create).not.toHaveBeenCalled();
      expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
      expect(gateway.emitBid).not.toHaveBeenCalled();
    },
  );

  it('rejects an opening bid above the auction base price', async () => {
    const { bid } = bidSetup(5000000, 20000000);
    await expect(bid(21000000)).rejects.toThrow('20000000');
  });

  it('preserves legacy bidding increments', async () => {
    const { bid, prisma } = bidSetup(5000000, 5000000);

    prisma.auction.findUnique.mockResolvedValue({
      format: null,
      id: 'test-auction',
      status: 'ACTIVE',
      phase: 'BIDDING',
      bidIncrements: {
        tiers: [{ upTo: 20000000, increment: 1000000 }],
        aboveLastTier: {
          mode: 'AUCTIONEER_DISCRETION',
          minimumIncrement: 2000000,
        },
      },
    } as any);

    prisma.bid.findFirst.mockResolvedValue({
      amount: 20000000,
      teamId: 'previous-team',
    } as any);

    expect(Number((await bid(21000000)).bid.amount)).toBe(21000000);
  });

  it('uses the auction snapshot instead of shared league rules', async () => {
    const { bid, prisma } = bidSetup(5000000, 5000000);

    prisma.auction.findUnique.mockResolvedValue({
      format: null,
      id: 'test-auction',
      status: 'ACTIVE',
      phase: 'BIDDING',
      bidIncrements: {
        mode: 'FIXED_EXACT',
        aboveLastTier: { mode: 'FIXED', increment: 2500000 },
      },
      leagueRules: {
        bidIncrements: {
          aboveLastTier: {
            mode: 'AUCTIONEER_DISCRETION',
            minimumIncrement: 2000000,
          },
        },
      },
    } as any);

    prisma.bid.findFirst.mockResolvedValue({
      amount: 100000000,
      teamId: 'previous-team',
    } as any);

    await expect(bid(102000000)).rejects.toThrow('102500000');
    expect(Number((await bid(102500000)).bid.amount)).toBe(102500000);
  });

  it('rejects bidding when the auction snapshot is missing', async () => {
    const { bid, prisma, gateway } = bidSetup(5000000, 5000000);

    prisma.auction.findUnique.mockResolvedValue({
      format: null,
      id: 'test-auction',
      status: 'ACTIVE',
      phase: 'BIDDING',
      bidIncrements: null,
    } as any);

    await expect(bid(5000000)).rejects.toThrow('not configured');
    expect(prisma.bid.create).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
    expect(gateway.emitBid).not.toHaveBeenCalled();
  });

  it('rejects a master price below the auction price', async () => {
    const { bid } = bidSetup(5000000, 20000000);
    await expect(bid(5000000)).rejects.toThrow('20000000');
  });

  it('accepts the higher auction-specific price', async () => {
    const { bid } = bidSetup(5000000, 20000000);
    expect(Number((await bid(20000000)).bid.amount)).toBe(20000000);
  });

  it('accepts an auction price below the master price', async () => {
    const { bid } = bidSetup(20000000, 5000000);
    expect(Number((await bid(5000000)).bid.amount)).toBe(5000000);
  });

  it('rejects a bid below the auction-specific price', async () => {
    const { bid } = bidSetup(20000000, 5000000);
    await expect(bid(3000000)).rejects.toThrow('5000000');
  });

  it('does not save, reset or broadcast an invalid bid', async () => {
    const { bid, prisma, gateway } = bidSetup(5000000, 20000000);

    await expect(bid(5000000)).rejects.toThrow();

    expect(prisma.bid.create).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
    expect(gateway.emitBid).not.toHaveBeenCalled();
  });

  it('resets the timer to 30 seconds and broadcasts a valid bid', async () => {
    vi.useFakeTimers();

    try {
      const now = new Date('2026-12-02T12:00:00Z');
      vi.setSystemTime(now);

      const { bid, prisma, gateway } = bidSetup(5000000, 20000000);
      await bid(20000000);

      const deadline = new Date(now.getTime() + 30000);

      expect(prisma.auctionPlayer.update).toHaveBeenCalledWith({
        where: { id: 'auction-player' },
        data: { biddingEndsAt: deadline },
      });

      expect(gateway.emitBid).toHaveBeenCalledOnce();
      expect(gateway.emitBid).toHaveBeenCalledWith(
        'test-auction',
        expect.objectContaining({
          amount: 20000000,
          biddingEndsAt: deadline,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Auction player completion timestamps', () => {

  describe('Manual bidding timer restart protection', () => {
    function restartSetup(currentSetNumber: number | null) {
      const { service, prisma, gateway, now, live } =
        settlementSetup(false, false, currentSetNumber !== null);

      prisma.auction.findUnique.mockResolvedValue({
        format: null,
        id: 'auction-1',
        status: 'ACTIVE',
        phase: 'BIDDING',
        currentSetNumber,
      });

      const restarted = {
        ...live,
        biddingEndsAt: new Date(now.getTime() + 30_000),
        team: null,
      };

      const update = vi.fn().mockResolvedValue(restarted);

      Object.assign(prisma.auctionPlayer, { update });

      return {
        service,
        prisma,
        gateway,
        now,
        live,
        restarted,
        update,
      };
    }

    it.each([1, 7, 42])(
      'rejects manual timer restart in set %s without mutation or broadcast',
      async currentSetNumber => {
        const { service, prisma, gateway, live, update } =
          restartSetup(currentSetNumber);

        const originalDeadline = live.biddingEndsAt.getTime();

        await expect(service.restartBiddingTimer('auction-1'))
          .rejects.toMatchObject({
            message:
              'Manual bidding timer restart is disabled for set-aware auctions. The timer resets only after a valid bid.',
            status: 400,
          });

        expect(prisma.auctionPlayer.findFirst)
          .not.toHaveBeenCalled();

        expect(update).not.toHaveBeenCalled();

        expect(prisma.auctionPlayer.updateMany)
          .not.toHaveBeenCalled();

        expect(prisma.auction.updateMany)
          .not.toHaveBeenCalled();

        expect(prisma.auctionTeam.updateMany)
          .not.toHaveBeenCalled();

        expect(prisma.bid.findFirst)
          .not.toHaveBeenCalled();

        expect(live.biddingEndsAt.getTime())
          .toBe(originalDeadline);

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }
      },
    );

    it('acquires the auction lock before rejecting a set-aware restart', async () => {
      const { service, prisma, update } = restartSetup(1);

      await expect(service.restartBiddingTimer('auction-1'))
        .rejects.toThrow('Manual bidding timer restart is disabled');

      expect(prisma.$executeRaw).toHaveBeenCalledOnce();

      expect(String(prisma.$executeRaw.mock.calls[0][0]))
        .toContain("SET LOCAL lock_timeout = '3s'");

      expect(prisma.$queryRaw).toHaveBeenCalledOnce();

      const sql = String(prisma.$queryRaw.mock.calls[0][0]);

      expect(sql).toContain('FROM "Auction"');
      expect(sql).toContain('FOR UPDATE');

      expect(prisma.$executeRaw.mock.invocationCallOrder[0])
        .toBeLessThan(prisma.$queryRaw.mock.invocationCallOrder[0]);

      expect(prisma.$queryRaw.mock.invocationCallOrder[0])
        .toBeLessThan(
          prisma.auction.findUnique.mock.invocationCallOrder[0],
        );

      expect(update).not.toHaveBeenCalled();
    });

    it('preserves legacy restart with an exact 30-second deadline', async () => {
      vi.useFakeTimers();

      try {
        const { service, prisma, gateway, now, restarted, update } =
          restartSetup(null);

        vi.setSystemTime(now);

        const result = await service.restartBiddingTimer('auction-1');

        expect(update).toHaveBeenCalledExactlyOnceWith({
          where: { id: 'player-1' },
          data: {
            biddingEndsAt: new Date(now.getTime() + 30_000),
          },
          include: {
            player: true,
            team: true,
          },
        });

        expect(result).toEqual(restarted);

        expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);

        expect(String(prisma.$queryRaw.mock.calls[1][0]))
          .toContain('FROM "AuctionPlayer"');

        expect(prisma.auction.updateMany)
          .not.toHaveBeenCalled();

        expect(prisma.auctionTeam.updateMany)
          .not.toHaveBeenCalled();

        expect(gateway.emitPlayerLive)
          .toHaveBeenCalledExactlyOnceWith('auction-1', {
            player: restarted,
            biddingEndsAt: restarted.biddingEndsAt,
          });
      } finally {
        vi.useRealTimers();
      }
    });

    it('emits the legacy restart event only after transaction completion', async () => {
      vi.useFakeTimers();

      try {
        const { service, prisma, gateway, now } =
          restartSetup(null);

        vi.setSystemTime(now);

        let transactionCompleted = false;

        prisma.$transaction.mockImplementation(async callback => {
          const result = await callback(prisma);

          expect(gateway.emitPlayerLive)
            .not.toHaveBeenCalled();

          transactionCompleted = true;

          return result;
        });

        gateway.emitPlayerLive.mockImplementation(() => {
          expect(transactionCompleted).toBe(true);
        });

        await service.restartBiddingTimer('auction-1');

        expect(transactionCompleted).toBe(true);

        expect(gateway.emitPlayerLive)
          .toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not broadcast when the legacy restart update fails', async () => {
      const { service, gateway, update } = restartSetup(null);

      const error = new Error('Simulated restart update failure');

      update.mockRejectedValue(error);

      await expect(service.restartBiddingTimer('auction-1'))
        .rejects.toBe(error);

      for (const emit of Object.values(gateway)) {
        expect(emit).not.toHaveBeenCalled();
      }
    });

    it('does not broadcast when the legacy restart transaction fails to commit', async () => {
      const { service, prisma, gateway, update } =
        restartSetup(null);

      const error = new Error('Simulated restart commit failure');

      prisma.$transaction.mockImplementation(async callback => {
        await callback(prisma);

        expect(gateway.emitPlayerLive)
          .not.toHaveBeenCalled();

        throw error;
      });

      await expect(service.restartBiddingTimer('auction-1'))
        .rejects.toBe(error);

      expect(update).toHaveBeenCalledOnce();

      for (const emit of Object.values(gateway)) {
        expect(emit).not.toHaveBeenCalled();
      }
    });
  });

  describe('Manual set-aware progression protection', () => {
    it.each([
      ['startBidding', 'IDLE', 'Manual bidding activation is disabled'],
      ['sellPlayer', 'BIDDING', 'Manual sale is disabled'],
      ['markPlayerUnsold', 'BIDDING', 'Manual UNSOLD settlement is disabled'],
    ] as const)(
      'blocks %s before player lookup or database mutation',
      async (operation, phase, message) => {
        const { service, prisma, gateway } =
          settlementSetup(true);

        prisma.auction.findUnique.mockResolvedValue({
          format: null,
          status: 'ACTIVE',
          phase,
          currentSetNumber: 1,
        });

        await expect(service[operation]('auction-1'))
          .rejects.toThrow(message);

        expect(prisma.$queryRaw).toHaveBeenCalledOnce();

        expect(prisma.auctionPlayer.findFirst)
          .not.toHaveBeenCalled();

        expect(prisma.bid.findFirst)
          .not.toHaveBeenCalled();

        expect(prisma.auctionPlayer.updateMany)
          .not.toHaveBeenCalled();

        expect(prisma.auctionTeam.updateMany)
          .not.toHaveBeenCalled();

        expect(prisma.auction.updateMany)
          .not.toHaveBeenCalled();

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }
      },
    );

    it.each([
      ['startBidding', 'IDLE', 'Manual bidding activation is disabled'],
      ['sellPlayer', 'BIDDING', 'Manual sale is disabled'],
      ['markPlayerUnsold', 'BIDDING', 'Manual UNSOLD settlement is disabled'],
    ] as const)(
      'blocks %s for a later auction set',
      async (operation, phase, message) => {
        const { service, prisma, gateway } =
          settlementSetup(false);

        prisma.auction.findUnique.mockResolvedValue({
          format: null,
          status: 'ACTIVE',
          phase,
          currentSetNumber: 7,
        });

        await expect(service[operation]('auction-1'))
          .rejects.toThrow(message);

        expect(prisma.auctionPlayer.findFirst)
          .not.toHaveBeenCalled();

        expect(prisma.auctionPlayer.updateMany)
          .not.toHaveBeenCalled();

        expect(prisma.auctionTeam.updateMany)
          .not.toHaveBeenCalled();

        expect(prisma.auction.updateMany)
          .not.toHaveBeenCalled();

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }
      },
    );

    it.each([true, false])(
      'preserves legacy manual settlement with explicit null set (sold=%s)',
      async sold => {
        const { service, prisma, gateway } =
          settlementSetup(sold, false, false);

        prisma.auction.findUnique.mockResolvedValue({
          format: null,
          status: 'ACTIVE',
          phase: 'BIDDING',
          currentSetNumber: null,
        });

        if (sold) {
          await service.sellPlayer('auction-1');
        } else {
          await service.markPlayerUnsold('auction-1');
        }

        expect(prisma.auctionPlayer.updateMany)
          .toHaveBeenCalledOnce();

        expect(prisma.auction.updateMany)
          .toHaveBeenCalledWith({
            where: {
              id: 'auction-1',
              status: 'ACTIVE',
            },
            data: { phase: 'IDLE' },
          });

        expect(
          sold
            ? gateway.emitPlayerSold
            : gateway.emitPlayerUnsold
        ).toHaveBeenCalledOnce();

        if (sold) {
          expect(prisma.auctionTeam.updateMany)
            .toHaveBeenCalledOnce();
        } else {
          expect(prisma.auctionTeam.updateMany)
            .not.toHaveBeenCalled();
        }
      },
    );
  });


  it.each([
    'IDLE',
    'SET_PREPARATION',
    'UNSOLD_NOMINATION',
    'FINISHED',
  ])('blocks live operations during %s phase', async phase => {
    const { service, prisma, gateway } = settlementSetup(true);

    prisma.auction.findUnique.mockResolvedValue({
      format: null,
      status: 'ACTIVE',
      phase,
    });

    await expect(service.restartBiddingTimer('auction-1'))
      .rejects.toThrow('BIDDING phase');

    await expect(service.sellPlayer('auction-1'))
      .rejects.toThrow('BIDDING phase');

    await expect(service.markPlayerUnsold('auction-1'))
      .rejects.toThrow('BIDDING phase');

    expect(prisma.auctionPlayer.findFirst).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.auctionTeam.updateMany).not.toHaveBeenCalled();
    expect(prisma.auction.updateMany).not.toHaveBeenCalled();

    for (const emit of Object.values(gateway)) {
      expect(emit).not.toHaveBeenCalled();
    }
  });

  it.each([
    'IDLE',
    'SET_PREPARATION',
    'UNSOLD_NOMINATION',
    'FINISHED',
  ])('skips automatic expiry during %s phase', async phase => {
    const { service, prisma, gateway } =
      settlementSetup(true, true);

    prisma.auction.findUnique.mockResolvedValue({
      format: null,
      status: 'ACTIVE',
      phase,
    });

    await service.processExpiredBiddingTimers();

    expect(prisma.auctionPlayer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          auction: {
            format: null,
            status: 'ACTIVE',
            phase: 'BIDDING',
          },
        }),
      }),
    );

    expect(prisma.auctionPlayer.findFirst).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.auctionTeam.updateMany).not.toHaveBeenCalled();
    expect(prisma.auction.updateMany).not.toHaveBeenCalled();

    for (const emit of Object.values(gateway)) {
      expect(emit).not.toHaveBeenCalled();
    }
  });

  function settlementSetup(
    sold: boolean,
    automatic = false,
    hasSet = true,
  ) {
    const now = new Date('2026-12-03T10:00:00Z');

    const team = {
      id: 'team-1',
      teamName: 'MI',
      remainingPurse: 1230000000,
    };

    const live = {
      id: 'player-1',
      auctionId: 'auction-1',
      status: 'LIVE',
      completedAt: null,
      queueOrder: 1,
      basePrice: 20000000,
      biddingEndsAt: new Date(now.getTime() - 1000),
      player: { name: 'Test Player' },
      setNumber: hasSet ? 1 : null,
      setCode: hasSet ? 'BA1' : null,
      setAssignmentSource: hasSet ? 'OFFICIAL' : null,
    };

    const settled = {
      ...live,
      status: sold ? 'SOLD' : 'UNSOLD',
      completedAt: now,
      team: sold ? team : null,
      soldPrice: sold ? 20000000 : null,
    };

    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({ format: null, status: 'ACTIVE', phase: 'BIDDING' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionPlayer: {
        findMany: vi.fn().mockResolvedValue([live]),
        findFirst: vi.fn()
          .mockResolvedValueOnce(live)
          .mockResolvedValueOnce(automatic ? null : live)
          .mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue(settled),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        count: vi.fn().mockResolvedValue(0),
      },
      auctionTeam: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue(team),
      },
      bid: {
        findFirst: vi.fn().mockResolvedValue(
          sold ? { teamId: team.id, amount: 20000000, team } : null,
        ),
      },
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ id: live.id }]),
      $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const gateway = {
      emitPlayerSold: vi.fn(),
      emitPlayerUnsold: vi.fn(),
      emitTeamUpdated: vi.fn(),
      emitPlayerLive: vi.fn(),
      emitAuctionStatus: vi.fn(),
    };

    const service = new AuctionsService(prisma as any, gateway as any);

    return { service, prisma, gateway, now, live };
  }

  it.each([
    ['manual SOLD with set', true, false, true],
    ['manual SOLD without set', true, false, false],
    ['manual UNSOLD with set', false, false, true],
    ['manual UNSOLD without set', false, false, false],
    ['automatic SOLD with set', true, true, true],
    ['automatic SOLD without set', true, true, false],
    ['automatic UNSOLD with set', false, true, true],
    ['automatic UNSOLD without set', false, true, false],
  ] as const)('records completedAt for %s', async (_, sold, automatic, hasSet) => {
    vi.useFakeTimers();

    try {
      const { service, prisma, gateway, now } =
        settlementSetup(sold, automatic, hasSet);

      vi.setSystemTime(now);

      if (automatic) {
        await service.processExpiredBiddingTimers();
      } else if (sold) {
        await service.sellPlayer('auction-1');
      } else {
        await service.markPlayerUnsold('auction-1');
      }

      expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'player-1',
          auctionId: 'auction-1',
          status: 'LIVE',
        },
        data: {
          status: sold ? 'SOLD' : 'UNSOLD',
          completedAt: now,
          teamId: sold ? 'team-1' : null,
          soldPrice: sold ? 20000000 : null,
        },
      });

      expect(sold ? gateway.emitPlayerSold : gateway.emitPlayerUnsold)
        .toHaveBeenCalledOnce();

      expect(prisma.auction.updateMany).toHaveBeenCalledWith({
        where: { id: 'auction-1', status: 'ACTIVE' },
        data: automatic
          ? { status: 'COMPLETED', phase: 'FINISHED' }
          : { phase: 'IDLE' },
      });

      if (automatic) {
        expect(gateway.emitAuctionStatus).toHaveBeenCalledWith(
          'auction-1',
          expect.objectContaining({
            status: 'COMPLETED',
            phase: 'FINISHED',
          }),
        );
      } else {
        expect(
          sold ? gateway.emitPlayerSold : gateway.emitPlayerUnsold
        ).toHaveBeenCalledWith(
          'auction-1',
          expect.objectContaining({ phase: 'IDLE' }),
        );
      }


      if (sold) {
        expect(gateway.emitPlayerSold).toHaveBeenCalledWith(
          'auction-1',
          expect.objectContaining({
            soldPrice: 20000000,
            result: expect.objectContaining({
              id: 'player-1',
              status: 'SOLD',
              completedAt: now,
              soldPrice: 20000000,
              queueOrder: 1,
              basePrice: 20000000,
              setNumber: hasSet ? 1 : null,
              setCode: hasSet ? 'BA1' : null,
              setAssignmentSource: hasSet ? 'OFFICIAL' : null,
            }),
          }),
        );

        const payload = gateway.emitPlayerSold.mock.calls[0][1];
        expect(payload.result).not.toHaveProperty('bids');
      } else {
        expect(gateway.emitPlayerUnsold).toHaveBeenCalledWith(
          'auction-1',
          expect.objectContaining({
            player: expect.objectContaining({
              id: 'player-1',
              status: 'UNSOLD',
              completedAt: now,
              soldPrice: null,
              queueOrder: 1,
              basePrice: 20000000,
              setNumber: hasSet ? 1 : null,
              setCode: hasSet ? 'BA1' : null,
              setAssignmentSource: hasSet ? 'OFFICIAL' : null,
            }),
          }),
        );
      }
    } finally {
      vi.useRealTimers();
    }
  });


  it.each([
    ['direct lock timeout', 'P2010', { code: '55P03' }],
    ['nested lock timeout', 'P2010', {
      driverAdapterError: {
        cause: { originalCode: '55P03' },
      },
    }],
    ['direct serialization conflict', 'P2010', {
      code: '40001',
    }],
    ['nested serialization conflict', 'P2010', {
      driverAdapterError: {
        cause: { originalCode: '40001' },
      },
    }],
    ['direct deadlock conflict', 'P2010', {
      code: '40P01',
    }],
    ['nested deadlock conflict', 'P2010', {
      driverAdapterError: {
        cause: { originalCode: '40P01' },
      },
    }],
    ['Prisma write conflict', 'P2034', {}],
  ] as const)(
    'defers automatic expiry for %s',
    async (_, code, meta) => {
      const { service, prisma, gateway } =
        settlementSetup(false, true);

      const { Prisma } = await import(
        '../../generated/prisma/client.js'
      );

      const { Logger } = await import('@nestjs/common');

      const warn = vi.spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});

      const errorLog = vi.spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});

      try {
        prisma.$queryRaw.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError(
            'Database concurrency conflict',
            {
              code,
              clientVersion: '7.10.1',
              meta,
            },
          ),
        );

        await expect(service.processExpiredBiddingTimers())
          .resolves.toBeUndefined();

        expect(warn).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(
            'Automatic expiry deferred due to database contention',
          ),
        );

        expect(errorLog).not.toHaveBeenCalled();

        expect(prisma.$transaction).toHaveBeenCalledOnce();
        expect(prisma.auctionPlayer.updateMany)
          .not.toHaveBeenCalled();
        expect(prisma.auctionTeam.updateMany)
          .not.toHaveBeenCalled();
        expect(prisma.auction.updateMany)
          .not.toHaveBeenCalled();

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }
      } finally {
        warn.mockRestore();
        errorLog.mockRestore();
      }
    },
  );

  it.each([
    ['unique constraint error', '23505'],
    ['SQL syntax error', '42601'],
  ])(
    'logs unexpected database errors during automatic expiry: %s',
    async (_, code) => {
      const { service, prisma, gateway } =
        settlementSetup(false, true);

      const { Prisma } = await import(
        '../../generated/prisma/client.js'
      );

      const { Logger } = await import('@nestjs/common');

      const warn = vi.spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});

      const errorLog = vi.spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});

      try {
        prisma.$queryRaw.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError(
            'Unexpected database error',
            {
              code: 'P2010',
              clientVersion: '7.10.1',
              meta: { code },
            },
          ),
        );

        await service.processExpiredBiddingTimers();

        expect(errorLog).toHaveBeenCalledOnce();
        expect(errorLog).toHaveBeenCalledWith(
          expect.stringContaining('Automatic expiry failed'),
        );

        expect(warn).not.toHaveBeenCalled();

        expect(prisma.auctionPlayer.updateMany)
          .not.toHaveBeenCalled();
        expect(prisma.auctionTeam.updateMany)
          .not.toHaveBeenCalled();
        expect(prisma.auction.updateMany)
          .not.toHaveBeenCalled();

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }
      } finally {
        warn.mockRestore();
        errorLog.mockRestore();
      }
    },
  );

  it('logs unexpected non-Prisma scheduler errors', async () => {
    const { service, prisma, gateway } =
      settlementSetup(false, true);

    const { Logger } = await import('@nestjs/common');

    const warn = vi.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      prisma.$transaction.mockRejectedValueOnce(
        new Error('Unexpected scheduler failure'),
      );

      await service.processExpiredBiddingTimers();

      expect(errorLog).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('Unexpected scheduler failure'),
      );

      expect(warn).not.toHaveBeenCalled();

      for (const emit of Object.values(gateway)) {
        expect(emit).not.toHaveBeenCalled();
      }
    } finally {
      warn.mockRestore();
      errorLog.mockRestore();
    }
  });

  it.each([true, false])(
    'recovers on the next scheduler cycle after contention (sold=%s)',
    async sold => {
      const { service, prisma, gateway, now } =
        settlementSetup(sold, true);

      const { Prisma } = await import(
        '../../generated/prisma/client.js'
      );

      const { Logger } = await import('@nestjs/common');

      const warn = vi.spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});

      const errorLog = vi.spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});

      vi.useFakeTimers();
      vi.setSystemTime(now);

      try {
        prisma.$queryRaw.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError(
            'Temporary lock timeout',
            {
              code: 'P2010',
              clientVersion: '7.10.1',
              meta: { code: '55P03' },
            },
          ),
        );

        await service.processExpiredBiddingTimers();

        expect(warn).toHaveBeenCalledOnce();
        expect(prisma.auctionPlayer.updateMany)
          .not.toHaveBeenCalled();
        expect(prisma.auctionTeam.updateMany)
          .not.toHaveBeenCalled();
        expect(prisma.auction.updateMany)
          .not.toHaveBeenCalled();

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }

        await service.processExpiredBiddingTimers();

        expect(prisma.$transaction).toHaveBeenCalledTimes(2);

        expect(prisma.auctionPlayer.updateMany)
          .toHaveBeenCalledOnce();

        expect(prisma.auctionPlayer.updateMany)
          .toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({
                status: sold ? 'SOLD' : 'UNSOLD',
                completedAt: now,
              }),
            }),
          );

        expect(prisma.auctionTeam.updateMany)
          .toHaveBeenCalledTimes(sold ? 1 : 0);

        expect(sold
          ? gateway.emitPlayerSold
          : gateway.emitPlayerUnsold
        ).toHaveBeenCalledOnce();

        expect(sold
          ? gateway.emitPlayerUnsold
          : gateway.emitPlayerSold
        ).not.toHaveBeenCalled();

        expect(gateway.emitTeamUpdated)
          .toHaveBeenCalledTimes(sold ? 1 : 0);

        expect(gateway.emitAuctionStatus)
          .toHaveBeenCalledOnce();

        expect(warn).toHaveBeenCalledOnce();
        expect(errorLog).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
        warn.mockRestore();
        errorLog.mockRestore();
      }
    },
  );

  it('continues processing other candidates after contention', async () => {
    const { service, prisma, gateway, live } =
      settlementSetup(false, true);

    const { Prisma } = await import(
      '../../generated/prisma/client.js'
    );

    const { Logger } = await import('@nestjs/common');

    const warn = vi.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      prisma.auctionPlayer.findMany.mockResolvedValueOnce([
        {
          ...live,
          id: 'blocked-player',
          auctionId: 'blocked-auction',
        },
        live,
      ]);

      prisma.$queryRaw.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError(
          'Temporary lock timeout',
          {
            code: 'P2010',
            clientVersion: '7.10.1',
            meta: { code: '55P03' },
          },
        ),
      );

      await service.processExpiredBiddingTimers();

      expect(prisma.$transaction).toHaveBeenCalledTimes(2);

      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('blocked-player'),
      );

      expect(errorLog).not.toHaveBeenCalled();

      expect(prisma.auctionPlayer.updateMany)
        .toHaveBeenCalledOnce();

      expect(gateway.emitPlayerUnsold)
        .toHaveBeenCalledOnce();

      expect(gateway.emitPlayerUnsold)
        .toHaveBeenCalledWith(
          live.auctionId,
          expect.objectContaining({
            player: expect.objectContaining({
              id: live.id,
              status: 'UNSOLD',
            }),
          }),
        );

      expect(gateway.emitPlayerSold)
        .not.toHaveBeenCalled();

      expect(gateway.emitTeamUpdated)
        .not.toHaveBeenCalled();

      expect(gateway.emitAuctionStatus)
        .toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
      errorLog.mockRestore();
    }
  });

  it('does not update completion time when sale has no valid bid', async () => {
    const { service, prisma, gateway } = settlementSetup(false);

    await expect(service.sellPlayer('auction-1')).rejects.toThrow('No valid bids');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitPlayerSold).not.toHaveBeenCalled();
  });

  it('does not mark a player with a valid bid as UNSOLD', async () => {
    const { service, prisma, gateway } = settlementSetup(true);

    await expect(service.markPlayerUnsold('auction-1'))
      .rejects.toThrow('valid bid');

    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitPlayerUnsold).not.toHaveBeenCalled();
  });


  function betweenSetSetup(
    sold: boolean,
    nextSet: number | null = 2,
    currentSet: number | null = 1,
  ) {
    const fixture = settlementSetup(sold, true);
    const { prisma, live, now } = fixture;

    const auction = {
      format: null,
      status: 'ACTIVE',
      phase: 'BIDDING',
      currentSetNumber: currentSet,
    };

    const next = {
      ...live,
      id: 'player-2',
      queueOrder: 2,
      setNumber: nextSet,
      status: 'QUEUED',
      biddingStartedAt: null,
      biddingEndsAt: null,
    };

    prisma.auction.findUnique.mockResolvedValue(auction);

    prisma.auctionPlayer.findFirst
      .mockReset()
      .mockResolvedValueOnce(live)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(next)
      .mockResolvedValue(null);

    return { ...fixture, auction, next, now };
  }

  describe('Automatic between-set preparation', () => {

    it.each([true, false])(
      'rejects inconsistent final-player metadata (sold=%s)',
      async sold => {
        const { service, prisma, gateway, live } =
          betweenSetSetup(sold);

        live.setNumber = 2;

        prisma.auctionPlayer.findFirst
          .mockReset()
          .mockResolvedValueOnce(live)
          .mockResolvedValue(null);

        const { Logger } = await import('@nestjs/common');

        const errorLog = vi.spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});

        try {
          await service.processExpiredBiddingTimers();

          expect(errorLog).toHaveBeenCalledOnce();

          expect(prisma.bid.findFirst)
            .not.toHaveBeenCalled();

          expect(prisma.auctionPlayer.updateMany)
            .not.toHaveBeenCalled();

          expect(prisma.auctionTeam.updateMany)
            .not.toHaveBeenCalled();

          expect(prisma.auction.updateMany)
            .not.toHaveBeenCalled();

          for (const emit of Object.values(gateway)) {
            expect(emit).not.toHaveBeenCalled();
          }
        } finally {
          errorLog.mockRestore();
        }
      },
    );

    it.each([true, false])(
      'rejects missing LIVE player set metadata (sold=%s)',
      async sold => {
        const { service, prisma, gateway, live } =
          betweenSetSetup(sold);

        Object.assign(live, { setNumber: null });

        const { Logger } = await import('@nestjs/common');

        const errorLog = vi.spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});

        try {
          await service.processExpiredBiddingTimers();

          expect(errorLog).toHaveBeenCalledOnce();

          expect(prisma.bid.findFirst)
            .not.toHaveBeenCalled();

          expect(prisma.auctionPlayer.updateMany)
            .not.toHaveBeenCalled();

          expect(prisma.auctionTeam.updateMany)
            .not.toHaveBeenCalled();

          expect(prisma.auction.updateMany)
            .not.toHaveBeenCalled();

          for (const emit of Object.values(gateway)) {
            expect(emit).not.toHaveBeenCalled();
          }
        } finally {
          errorLog.mockRestore();
        }
      },
    );

    it.each([true, false])(
      'rejects mismatched LIVE set before any settlement work (sold=%s)',
      async sold => {
        const { service, prisma, gateway, live } =
          betweenSetSetup(sold, 3, 2);

        live.setNumber = 1;

        const { Logger } = await import('@nestjs/common');

        const errorLog = vi.spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});

        try {
          await service.processExpiredBiddingTimers();

          expect(errorLog).toHaveBeenCalledOnce();

          expect(prisma.auctionPlayer.findFirst)
            .toHaveBeenCalledOnce();

          expect(prisma.bid.findFirst)
            .not.toHaveBeenCalled();

          expect(prisma.auctionPlayer.updateMany)
            .not.toHaveBeenCalled();

          expect(prisma.auctionTeam.updateMany)
            .not.toHaveBeenCalled();

          expect(prisma.auction.updateMany)
            .not.toHaveBeenCalled();

          for (const emit of Object.values(gateway)) {
            expect(emit).not.toHaveBeenCalled();
          }
        } finally {
          errorLog.mockRestore();
        }
      },
    );


    it.each([true, false])(
      'enters next-set preparation after settlement (sold=%s)',
      async sold => {
        vi.useFakeTimers();

        try {
          const { service, prisma, gateway, now } =
            betweenSetSetup(sold);

          vi.setSystemTime(now);

          await service.processExpiredBiddingTimers();

          const deadline = new Date(now.getTime() + 60_000);

          expect(prisma.auction.updateMany).toHaveBeenCalledExactlyOnceWith({
            where: {
              id: 'auction-1',
              status: 'ACTIVE',
              phase: 'BIDDING',
              currentSetNumber: 1,
            },
            data: {
              phase: 'SET_PREPARATION',
              currentSetNumber: 2,
              preparationEndsAt: deadline,
            },
          });

          expect(prisma.auctionPlayer.updateMany)
            .toHaveBeenCalledOnce();

          expect(prisma.auctionPlayer.updateMany)
            .toHaveBeenCalledWith(
              expect.objectContaining({
                data: expect.objectContaining({
                  status: sold ? 'SOLD' : 'UNSOLD',
                  completedAt: now,
                }),
              }),
            );

          expect(prisma.auctionTeam.updateMany)
            .toHaveBeenCalledTimes(sold ? 1 : 0);

          if (sold) {
            expect(prisma.auctionTeam.updateMany)
              .toHaveBeenCalledWith({
                where: {
                  id: 'team-1',
                  auctionId: 'auction-1',
                  remainingPurse: { gte: 20000000 },
                },
                data: {
                  remainingPurse: { decrement: 20000000 },
                },
              });
          }

          expect(gateway.emitPlayerLive).not.toHaveBeenCalled();

          expect(gateway.emitAuctionStatus)
            .toHaveBeenCalledExactlyOnceWith(
              'auction-1',
              {
                status: 'ACTIVE',
                phase: 'SET_PREPARATION',
                auction: {
                  id: 'auction-1',
                  status: 'ACTIVE',
                  phase: 'SET_PREPARATION',
                  currentSetNumber: 2,
                  preparationEndsAt: deadline,
                },
              },
            );

          const settlement = sold
            ? gateway.emitPlayerSold
            : gateway.emitPlayerUnsold;

          expect(settlement).toHaveBeenCalledOnce();

          expect(settlement.mock.invocationCallOrder[0])
            .toBeLessThan(
              gateway.emitAuctionStatus.mock.invocationCallOrder[0],
            );

          expect(gateway.emitTeamUpdated)
            .toHaveBeenCalledTimes(sold ? 1 : 0);

          if (sold) {
            expect(gateway.emitTeamUpdated.mock.invocationCallOrder[0])
              .toBeLessThan(
                gateway.emitAuctionStatus.mock.invocationCallOrder[0],
              );
          }
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it.each([true, false])(
      'activates the next player immediately within the same set (sold=%s)',
      async sold => {
        vi.useFakeTimers();

        try {
          const { service, prisma, gateway, next, now } =
            betweenSetSetup(sold, 1);

          vi.setSystemTime(now);

          const activated = {
            ...next,
            status: 'LIVE',
            biddingStartedAt: now,
            biddingEndsAt: new Date(now.getTime() + 30_000),
            team: null,
          };

          prisma.auctionPlayer.findUnique
            .mockResolvedValueOnce({
              ...next,
              id: 'player-1',
              status: sold ? 'SOLD' : 'UNSOLD',
              completedAt: now,
              soldPrice: sold ? 20000000 : null,
            })
            .mockResolvedValueOnce(activated);

          await service.processExpiredBiddingTimers();

          expect(prisma.auctionPlayer.updateMany)
            .toHaveBeenCalledTimes(2);

          expect(prisma.auctionPlayer.updateMany)
            .toHaveBeenCalledWith({
              where: {
                id: next.id,
                auctionId: 'auction-1',
                status: 'QUEUED',
              },
              data: {
                status: 'LIVE',
                biddingStartedAt: now,
                biddingEndsAt: new Date(now.getTime() + 30_000),
              },
            });

          expect(prisma.auction.updateMany)
            .toHaveBeenCalledExactlyOnceWith({
              where: { id: 'auction-1', status: 'ACTIVE' },
              data: { phase: 'BIDDING' },
            });

          expect(gateway.emitPlayerLive)
            .toHaveBeenCalledExactlyOnceWith(
              'auction-1',
              {
                phase: 'BIDDING',
                player: activated,
                biddingEndsAt: activated.biddingEndsAt,
              },
            );

          expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it('skips empty intermediate sets', async () => {
      const { service, prisma, gateway } =
        betweenSetSetup(false, 6);

      await service.processExpiredBiddingTimers();

      expect(prisma.auctionPlayer.findFirst)
        .toHaveBeenLastCalledWith({
          where: {
            auctionId: 'auction-1',
            status: 'QUEUED',
          },
          orderBy: { queueOrder: 'asc' },
        });

      expect(prisma.auction.updateMany)
        .toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              phase: 'SET_PREPARATION',
              currentSetNumber: 6,
            }),
          }),
        );

      expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
    });

    it.each([true, false])(
      'completes a set-aware auction after the final player (sold=%s)',
      async sold => {
        const { service, prisma, gateway, live } =
          betweenSetSetup(sold);

        prisma.auctionPlayer.findFirst
          .mockReset()
          .mockResolvedValueOnce(live)
          .mockResolvedValue(null);

        await service.processExpiredBiddingTimers();

        expect(prisma.auction.updateMany)
          .toHaveBeenCalledExactlyOnceWith({
            where: { id: 'auction-1', status: 'ACTIVE' },
            data: {
              status: 'COMPLETED',
              phase: 'FINISHED',
            },
          });

        expect(gateway.emitAuctionStatus)
          .toHaveBeenCalledExactlyOnceWith(
            'auction-1',
            expect.objectContaining({
              status: 'COMPLETED',
              phase: 'FINISHED',
            }),
          );

        expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['missing next set', null, 1, 1],
      ['backward next set', 1, 2, 2],
      ['mismatched current player set', 3, 2, 1],
    ] as const)(
      'rejects invalid set metadata: %s',
      async (_, nextSet, currentSet, liveSet) => {
        const { service, prisma, gateway, live } =
          betweenSetSetup(false, nextSet, currentSet);

        live.setNumber = liveSet;

        const { Logger } = await import('@nestjs/common');

        const errorLog = vi.spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});

        try {
          await service.processExpiredBiddingTimers();

          expect(errorLog).toHaveBeenCalledOnce();

          expect(prisma.auction.updateMany)
            .not.toHaveBeenCalled();

          expect(
            prisma.auctionPlayer.updateMany.mock.calls.some(
              ([args]) => args.data.status === 'LIVE',
            ),
          ).toBe(false);

          for (const emit of Object.values(gateway)) {
            expect(emit).not.toHaveBeenCalled();
          }
        } finally {
          errorLog.mockRestore();
        }
      },
    );

    it.each([true, false])(
      'does not broadcast when preparation update fails (sold=%s)',
      async sold => {
        const { service, prisma, gateway } =
          betweenSetSetup(sold);

        prisma.auction.updateMany.mockResolvedValue({ count: 0 });

        const { Logger } = await import('@nestjs/common');

        const errorLog = vi.spyOn(Logger.prototype, 'error')
          .mockImplementation(() => {});

        try {
          await service.processExpiredBiddingTimers();

          expect(errorLog).toHaveBeenCalledOnce();

          expect(errorLog).toHaveBeenCalledWith(
            expect.stringContaining(
              'The auction state changed during next-set preparation',
            ),
          );

          expect(prisma.auctionPlayer.updateMany)
            .toHaveBeenCalledOnce();

          for (const emit of Object.values(gateway)) {
            expect(emit).not.toHaveBeenCalled();
          }
        } finally {
          errorLog.mockRestore();
        }
      },
    );

    it('broadcasts preparation only after transaction completion', async () => {
      const { service, prisma, gateway } =
        betweenSetSetup(true);

      let committed = false;

      prisma.$transaction.mockImplementation(async callback => {
        const result = await callback(prisma);

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }

        committed = true;

        return result;
      });

      await service.processExpiredBiddingTimers();

      expect(committed).toBe(true);
      expect(gateway.emitPlayerSold).toHaveBeenCalledOnce();
      expect(gateway.emitTeamUpdated).toHaveBeenCalledOnce();
      expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
      expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
    });

    it('does not broadcast when the transaction fails after its callback', async () => {
      const { service, prisma, gateway } =
        betweenSetSetup(true);

      const { Logger } = await import('@nestjs/common');

      const errorLog = vi.spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});

      prisma.$transaction.mockImplementation(async callback => {
        await callback(prisma);
        throw new Error('Simulated transaction commit failure');
      });

      try {
        await service.processExpiredBiddingTimers();

        expect(errorLog).toHaveBeenCalledOnce();

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }
      } finally {
        errorLog.mockRestore();
      }
    });

    it.each([true, false])(
      'does not repeat settlement after entering preparation (sold=%s)',
      async sold => {
        const { service, prisma, gateway, auction } =
          betweenSetSetup(sold);

        await service.processExpiredBiddingTimers();

        prisma.auction.findUnique.mockResolvedValue({
          ...auction,
          phase: 'SET_PREPARATION',
          currentSetNumber: 2,
        });

        // Simulate a stale expiry candidate on the next scheduler cycle.
        await service.processExpiredBiddingTimers();

        expect(prisma.$transaction).toHaveBeenCalledTimes(2);

        expect(prisma.auctionPlayer.updateMany)
          .toHaveBeenCalledOnce();

        expect(prisma.auctionTeam.updateMany)
          .toHaveBeenCalledTimes(sold ? 1 : 0);

        expect(prisma.auction.updateMany)
          .toHaveBeenCalledOnce();

        expect(gateway.emitAuctionStatus)
          .toHaveBeenCalledOnce();

        expect(sold
          ? gateway.emitPlayerSold
          : gateway.emitPlayerUnsold
        ).toHaveBeenCalledOnce();

        expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
      },
    );

    it('preserves automatic progression for legacy auctions', async () => {
      const { service, prisma, gateway, next, now } =
        betweenSetSetup(false, null, null);

      prisma.auctionPlayer.findUnique
        .mockResolvedValueOnce({
          ...next,
          id: 'player-1',
          status: 'UNSOLD',
          completedAt: now,
        })
        .mockResolvedValueOnce({
          ...next,
          status: 'LIVE',
          biddingEndsAt: new Date(now.getTime() + 30_000),
        });

      await service.processExpiredBiddingTimers();

      expect(prisma.auctionPlayer.updateMany)
        .toHaveBeenCalledTimes(2);

      expect(prisma.auction.updateMany)
        .toHaveBeenCalledExactlyOnceWith({
          where: { id: 'auction-1', status: 'ACTIVE' },
          data: { phase: 'BIDDING' },
        });

      expect(gateway.emitPlayerLive).toHaveBeenCalledOnce();
      expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
    });
  });

  it('does not set completedAt when activating the next player', async () => {
    const { service, prisma, gateway, live } =
      settlementSetup(false, true);

    const next = {
      ...live,
      id: 'player-2',
      status: 'LIVE',
      completedAt: null,
    };

    prisma.auctionPlayer.findFirst
      .mockReset()
      .mockResolvedValueOnce(live)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: next.id,
        setNumber: null,
      });

    prisma.auctionPlayer.findUnique.mockResolvedValueOnce({
      ...live,
      status: 'UNSOLD',
      completedAt: new Date(),
      team: null,
      soldPrice: null,
    }).mockResolvedValueOnce({
      ...next,
      team: null,
      soldPrice: null,
    });

    await service.processExpiredBiddingTimers();

    const activation = prisma.auctionPlayer.updateMany.mock.calls
      .map(([args]) => args)
      .find(args => args.data.status === 'LIVE');

    expect(activation).toBeDefined();
    expect(activation?.data).not.toHaveProperty('completedAt');

    expect(prisma.auction.updateMany).toHaveBeenCalledWith({
      where: { id: 'auction-1', status: 'ACTIVE' },
      data: { phase: 'BIDDING' },
    });

    expect(gateway.emitPlayerLive).toHaveBeenCalledWith(
      'auction-1',
      expect.objectContaining({ phase: 'BIDDING' }),
    );

    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();

    expect(gateway.emitPlayerLive).toHaveBeenCalledOnce();
  });
});

describe('Set-aware individual player addition', () => {
  function additionSetup(
    queue: any[] = [],
    setNumber: number | null = 2,
    mode = 'EXISTING_LEAGUE',
    status = 'DRAFT',
  ) {
    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          format: null,
          status, mode, leagueId: 'IPL', season: '2026',
        }),
      },
      player: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'new-player', basePrice: 10000000,
          name: 'New Player',
        }),
      },
      leagueAuctionPlayer: {
        findUnique: vi.fn().mockResolvedValue({
          verified: true,
          basePrice: 5000000,
          officialSerial: setNumber === null ? null : 20,
          setNumber,
          setCode: setNumber === null ? null : 'AL1',
          setAssignmentSource:
            setNumber === null ? null : 'OFFICIAL',
        }),
      },
      auctionPlayer: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue(queue),
        update: vi.fn().mockResolvedValue({}),
        create: vi.fn().mockImplementation(async ({ data }) => data),
      },
      bid: {
        count: vi.fn().mockResolvedValue(0),
      },
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([]),
      $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const service = new AuctionsService(prisma as any, {} as any);

    return {
      prisma,
      add: () => service.addPlayerToAuction(
        'test-auction', 'new-player',
      ),
    };
  }

  const entry = (
    id: string,
    queueOrder: number,
    setNumber: number | null,
    status = 'QUEUED',
  ) => ({
    id, queueOrder, setNumber, status,
    playerId: id,
    officialSerial: setNumber === null ? null : queueOrder * 5,
    setAssignmentSource: setNumber === null ? null : 'OFFICIAL',
    player: { name: id },
  });

  it('copies season price and set metadata into an empty queue', async () => {
    const { add } = additionSetup();

    expect(await add()).toMatchObject({
      queueOrder: 1,
      basePrice: 5000000,
      setNumber: 2,
      setCode: 'AL1',
      officialSerial: 20,
      setAssignmentSource: 'OFFICIAL',
    });
  });

  it('inserts into the correct set and shifts positions safely', async () => {
    const { add, prisma } = additionSetup([
      entry('a', 1, 1),
      entry('b', 2, 2),
      entry('c', 3, 3),
      entry('d', 4, 4),
    ]);

    expect(await add()).toMatchObject({ queueOrder: 3 });

    expect(prisma.auctionPlayer.update.mock.calls).toEqual([
      [{ where: { id: 'd' }, data: { queueOrder: 5 } }],
      [{ where: { id: 'c' }, data: { queueOrder: 4 } }],
    ]);
  });

  it('appends when the official serial is higher within the same set', async () => {
    const { add, prisma } = additionSetup([
      entry('a', 1, 2),
      entry('b', 2, 2),
    ]);

    expect(await add()).toMatchObject({ queueOrder: 3 });
    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
  });

  it('inserts official players according to their serial', async () => {
    const { add, prisma } = additionSetup([
      { ...entry('a', 1, 2), officialSerial: 10 },
      { ...entry('b', 2, 2), officialSerial: 30 },
    ]);

    expect(await add()).toMatchObject({
      queueOrder: 2,
      officialSerial: 20,
    });

    expect(prisma.auctionPlayer.update.mock.calls).toEqual([
      [{ where: { id: 'b' }, data: { queueOrder: 3 } }],
    ]);
  });

  it('places retained players before official players', async () => {
    const { add, prisma } = additionSetup([
      entry('a', 1, 2),
      entry('b', 2, 2),
    ]);

    prisma.leagueAuctionPlayer.findUnique.mockResolvedValue({
      verified: true,
      basePrice: 20000000,
      setNumber: 2,
      setCode: 'AL1',
      officialSerial: null,
      setAssignmentSource: 'MOCK_RETAINED',
    });

    expect(await add()).toMatchObject({
      queueOrder: 1,
      officialSerial: null,
      setAssignmentSource: 'MOCK_RETAINED',
    });
  });

  it('orders retained players alphabetically during draft', async () => {
    const retained = (id: string, order: number, name: string) => ({
      ...entry(id, order, 2),
      officialSerial: null,
      setAssignmentSource: 'MOCK_RETAINED',
      player: { name },
    });

    const { add, prisma } = additionSetup([
      retained('a', 1, 'Adam'),
      retained('b', 2, 'Zack'),
      entry('c', 3, 2),
    ]);

    prisma.leagueAuctionPlayer.findUnique.mockResolvedValue({
      verified: true,
      basePrice: 20000000,
      setNumber: 2,
      setCode: 'AL1',
      officialSerial: null,
      setAssignmentSource: 'MOCK_RETAINED',
    });

    expect(await add()).toMatchObject({ queueOrder: 2 });
  });

  it('preserves the serial of a mock adjusted player', async () => {
    const { add, prisma } = additionSetup([
      { ...entry('a', 1, 2), officialSerial: 350 },
      { ...entry('b', 2, 2), officialSerial: 369 },
    ]);

    prisma.leagueAuctionPlayer.findUnique.mockResolvedValue({
      verified: true,
      basePrice: 3000000,
      setNumber: 2,
      setCode: 'AL1',
      officialSerial: 360,
      setAssignmentSource: 'MOCK_ADJUSTMENT',
    });

    expect(await add()).toMatchObject({
      queueOrder: 2,
      officialSerial: 360,
      setAssignmentSource: 'MOCK_ADJUSTMENT',
    });
  });

  it('inserts before unassigned players in a mixed queue', async () => {
    const { add } = additionSetup([
      entry('a', 1, 1),
      entry('b', 2, null),
    ]);

    expect(await add()).toMatchObject({ queueOrder: 2 });
  });

  it('preserves legacy queues without set snapshots', async () => {
    const { add, prisma } = additionSetup([
      entry('a', 1, null),
      entry('b', 2, null),
    ]);

    expect(await add()).toMatchObject({
      queueOrder: 3,
      setNumber: null,
      setCode: null,
      setAssignmentSource: null,
    });

    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
  });

  it('preserves Custom auction pricing and ordering', async () => {
    const { add, prisma } = additionSetup(
      [entry('a', 1, null)], null, 'CUSTOM',
    );

    expect(await add()).toMatchObject({
      queueOrder: 2,
      basePrice: 10000000,
      setNumber: null,
    });

    expect(prisma.leagueAuctionPlayer.findUnique)
      .not.toHaveBeenCalled();
  });

  it('rejects additions to active auctions', async () => {
    const { add, prisma } = additionSetup(
      [], 2, 'EXISTING_LEAGUE', 'ACTIVE',
    );

    await expect(add()).rejects.toThrow('before the auction starts');
    expect(prisma.auctionPlayer.create).not.toHaveBeenCalled();
  });

  it('rejects duplicate players', async () => {
    const { add, prisma } = additionSetup();

    prisma.auctionPlayer.findUnique.mockResolvedValue({
      id: 'existing-player',
    } as any);

    await expect(add()).rejects.toThrow('already added');
  });

  it('rejects unverified players', async () => {
    const { add, prisma } = additionSetup();

    prisma.leagueAuctionPlayer.findUnique.mockResolvedValue({
      verified: false,
    } as any);

    await expect(add()).rejects.toThrow('not verified');
  });

  it('protects processed player records', async () => {
    const { add, prisma } = additionSetup([
      entry('a', 1, 1, 'SOLD'),
    ]);

    await expect(add()).rejects.toThrow('Processed');
    expect(prisma.auctionPlayer.update).not.toHaveBeenCalled();
  });

  it('rejects additions when bids already exist', async () => {
    const { add, prisma } = additionSetup();

    prisma.bid.count.mockResolvedValue(1);

    await expect(add()).rejects.toThrow('after bidding');
    expect(prisma.auctionPlayer.create).not.toHaveBeenCalled();
  });

  it('acquires the auction lock before reading its status', async () => {
    const { add, prisma } = additionSetup();

    await add();

    expect(prisma.$queryRaw).toHaveBeenCalledOnce();

    expect(prisma.$queryRaw.mock.invocationCallOrder[0])
      .toBeLessThan(
        prisma.auction.findUnique.mock.invocationCallOrder[0],
      );
  });
});

describe('Auction bidding phase activation', () => {

  it.each([
    'BIDDING',
    'SET_PREPARATION',
    'UNSOLD_NOMINATION',
    'FINISHED',
  ])('rejects starting bidding during %s phase', async phase => {
    const { service, prisma, gateway } = phaseSetup();

    prisma.auction.findUnique.mockResolvedValue({
      format: null,
      id: 'auction-1',
      status: 'ACTIVE',
      phase,
    });

    await expect(service.startBidding('auction-1'))
      .rejects.toThrow('IDLE phase');

    expect(prisma.auctionPlayer.findFirst).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.auction.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
  });

  function phaseSetup() {
    const queued = {
      id: 'player-1',
      auctionId: 'auction-1',
      status: 'QUEUED',
    };

    const live = {
      ...queued,
      status: 'LIVE',
      biddingEndsAt: new Date(Date.now() + 30_000),
    };

    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          format: null,
          id: 'auction-1',
          status: 'ACTIVE',
          phase: 'IDLE',
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionPlayer: {
        findFirst: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(queued),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue(live),
      },
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'auction-1' }]),
      $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const gateway = { emitPlayerLive: vi.fn() };
    const service = new AuctionsService(prisma as any, gateway as any);

    return { service, prisma, gateway, live };
  }

  it('changes IDLE to BIDDING with a 30-second timer', async () => {
    vi.useFakeTimers();

    try {
      const now = new Date('2026-12-04T10:00:00Z');
      vi.setSystemTime(now);

      const { service, prisma, gateway } = phaseSetup();

      await service.startBidding('auction-1');

      expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledWith({
        where: { id: 'player-1', status: 'QUEUED' },
        data: {
          status: 'LIVE',
          biddingStartedAt: now,
          biddingEndsAt: new Date(now.getTime() + 30_000),
        },
      });

      expect(prisma.auction.updateMany).toHaveBeenCalledWith({
        where: { id: 'auction-1', status: 'ACTIVE' },
        data: { phase: 'BIDDING' },
      });

      expect(gateway.emitPlayerLive).toHaveBeenCalledWith(
        'auction-1',
        expect.objectContaining({ phase: 'BIDDING' }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects activation when another player is LIVE', async () => {
    const { service, prisma, gateway, live } = phaseSetup();

    prisma.auctionPlayer.findFirst
      .mockReset()
      .mockResolvedValue(live);

    await expect(service.startBidding('auction-1'))
      .rejects.toThrow('already LIVE');

    expect(prisma.auction.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
  });

  it('rejects activation when the queue is empty', async () => {
    const { service, prisma, gateway } = phaseSetup();

    prisma.auctionPlayer.findFirst
      .mockReset()
      .mockResolvedValue(null);

    await expect(service.startBidding('auction-1'))
      .rejects.toThrow('no queued players');

    expect(prisma.auction.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
  });

  it('does not change phase when player activation fails', async () => {
    const { service, prisma, gateway } = phaseSetup();

    prisma.auctionPlayer.updateMany
      .mockResolvedValue({ count: 0 });

    await expect(service.startBidding('auction-1'))
      .rejects.toThrow('bidding state changed');

    expect(prisma.auction.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
  });

  it('acquires the auction lock before reading auction state', async () => {
    const { service, prisma } = phaseSetup();

    await service.startBidding('auction-1');

    expect(prisma.$queryRaw).toHaveBeenCalledOnce();

    const sql = String(prisma.$queryRaw.mock.calls[0][0]);

    expect(sql).toContain('FROM "Auction"');
    expect(sql).toContain('FOR UPDATE');

    expect(prisma.$queryRaw.mock.invocationCallOrder[0])
      .toBeLessThan(
        prisma.auction.findUnique.mock.invocationCallOrder[0],
      );
  });
});


describe('Auction transaction concurrency regression', () => {
  const auctionId = 'test-auction';

  const operations: {
    name: string;
    run: (service: AuctionsService) => Promise<unknown>;
  }[] = [
    {
      name: 'start auction',
      run: service => service.startAuction(auctionId),
    },
    {
      name: 'save player pool',
      run: service => service.savePlayerPool(auctionId, [
        '00000000-0000-4000-8000-000000000001',
      ]),
    },
    {
      name: 'add player',
      run: service => service.addPlayerToAuction(
        auctionId, 'test-player',
      ),
    },
    {
      name: 'start bidding',
      run: service => service.startBidding(auctionId),
    },
    {
      name: 'restart bidding timer',
      run: service => service.restartBiddingTimer(auctionId),
    },
    {
      name: 'place bid',
      run: service => service.placeBid(auctionId, {
        teamId: 'test-team',
        amount: 20000000,
      }),
    },
    {
      name: 'sell player',
      run: service => service.sellPlayer(auctionId),
    },
    {
      name: 'mark player unsold',
      run: service => service.markPlayerUnsold(auctionId),
    },
  ];

  const conflicts = [
    {
      name: 'direct lock timeout',
      code: 'P2010',
      meta: { code: '55P03' },
    },
    {
      name: 'nested lock timeout',
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { originalCode: '55P03' },
        },
      },
    },
    {
      name: 'direct serialization conflict',
      code: 'P2010',
      meta: { code: '40001' },
    },
    {
      name: 'nested serialization conflict',
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { originalCode: '40001' },
        },
      },
    },
    {
      name: 'Prisma write conflict',
      code: 'P2034',
      meta: {},
    },
  ];

  const unrelatedErrors = [
    {
      name: 'unique constraint error',
      code: 'P2010',
      meta: { code: '23505' },
    },
    {
      name: 'SQL syntax error',
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { originalCode: '42601' },
        },
      },
    },
  ];

  function concurrencySetup(error: unknown) {
    const prisma = {
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          format: null,
          id: auctionId,
          status: 'DRAFT',
          mode: 'EXISTING_LEAGUE',
          leagueId: 'IPL',
          season: '2026',
          selectedTeams: ['MI', 'CSK'],
          leagueRulesId: 'test-rules',
          bidIncrements: {
            mode: 'FIXED_EXACT',
            tiers: [
              { below: 10000000, increment: 500000 },
              { below: 20000000, increment: 1000000 },
              { below: 100000000, increment: 2000000 },
            ],
            aboveLastTier: {
              mode: 'FIXED',
              increment: 2500000,
            },
          },
          leagueRules: {
            verified: true,
            leagueId: 'IPL',
            teamPurse: 1250000000,
          },
        }),
      },
      auctionTeam: {
        findMany: vi.fn().mockResolvedValue([
          { teamCode: 'MI' },
          { teamCode: 'CSK' },
        ]),
      },
      auctionPlayer: {
        count: vi.fn().mockResolvedValue(2),
      },
      $transaction: vi.fn().mockRejectedValue(error),
    };

    const gateway = {
      emitAuctionStatus: vi.fn(),
      emitPlayerLive: vi.fn(),
      emitBid: vi.fn(),
      emitPlayerSold: vi.fn(),
      emitPlayerUnsold: vi.fn(),
      emitTeamUpdated: vi.fn(),
    };

    const service = new AuctionsService(
      prisma as any,
      gateway as any,
    );

    return { service, prisma, gateway };
  }

  describe.each(operations)('$name', ({ run }) => {
    it.each(conflicts)(
      'returns HTTP 409 for $name',
      async ({ code, meta }) => {
        const { Prisma } = await import(
          '../../generated/prisma/client.js'
        );

        const error = new Prisma.PrismaClientKnownRequestError(
          'Database concurrency conflict',
          {
            code,
            clientVersion: '7.10.1',
            meta,
          },
        );

        const { service, prisma, gateway } =
          concurrencySetup(error);

        await expect(run(service)).rejects.toMatchObject({
          status: 409,
        });

        expect(prisma.$transaction).toHaveBeenCalledOnce();

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }
      },
    );

    it.each(unrelatedErrors)(
      'preserves $name',
      async ({ code, meta }) => {
        const { Prisma } = await import(
          '../../generated/prisma/client.js'
        );

        const error = new Prisma.PrismaClientKnownRequestError(
          'Unrelated database error',
          {
            code,
            clientVersion: '7.10.1',
            meta,
          },
        );

        const { service, prisma, gateway } =
          concurrencySetup(error);

        await expect(run(service)).rejects.toBe(error);

        expect(prisma.$transaction).toHaveBeenCalledOnce();

        for (const emit of Object.values(gateway)) {
          expect(emit).not.toHaveBeenCalled();
        }
      },
    );

    it('preserves unexpected transaction errors', async () => {
      const error = new Error('Unexpected database failure');

      const { service, prisma, gateway } =
        concurrencySetup(error);

      await expect(run(service)).rejects.toBe(error);

      expect(prisma.$transaction).toHaveBeenCalledOnce();

      for (const emit of Object.values(gateway)) {
        expect(emit).not.toHaveBeenCalled();
      }
    });
  });
});

describe('Automatic preparation expiry', () => {
  function preparationSetup() {
    const now = new Date('2026-12-04T10:00:00Z');

    const auction = {
      id: 'auction-1',
      format: null,
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      currentSetNumber: 4,
      preparationEndsAt: new Date(now.getTime() - 1000),
    };

    const queued = {
      id: 'player-1',
      auctionId: auction.id,
      status: 'QUEUED',
      setNumber: 4,
      queueOrder: 1,
      biddingStartedAt: null,
      biddingEndsAt: null,
      completedAt: null,
    };

    const live = {
      ...queued,
      status: 'LIVE',
      biddingStartedAt: now,
      biddingEndsAt: new Date(now.getTime() + 30_000),
      player: { name: 'Test Player' },
      team: null,
    };

    const prisma = {
      auction: {
        findMany: vi.fn().mockResolvedValue([{ id: auction.id }]),
        findUnique: vi.fn().mockResolvedValue(auction),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionPlayer: {
        findFirst: vi.fn().mockImplementation(async args =>
          args.where.status === 'LIVE' ? null : queued
        ),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue(live),
      },
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ id: auction.id }]),
      $transaction: vi.fn(),
    };

    prisma.$transaction.mockImplementation(
      async callback => callback(prisma),
    );

    const gateway = {
      emitAuctionStatus: vi.fn(),
      emitPlayerLive: vi.fn(),
    };

    const service = new AuctionsService(
      prisma as any,
      gateway as any,
    );

    return { service, prisma, gateway, auction, queued, live, now };
  }

  it.each([-1000, 0])(
    'activates preparation at deadline offset %s milliseconds',
    async offset => {
      vi.useFakeTimers();

      try {
        const { service, prisma, gateway, auction, live, now } =
          preparationSetup();

        vi.setSystemTime(now);

        auction.preparationEndsAt =
          new Date(now.getTime() + offset);

        await service.processExpiredPreparationTimers();

        expect(prisma.auction.findMany).toHaveBeenCalledWith({
          where: {
            format: null,
            status: 'ACTIVE',
            phase: 'SET_PREPARATION',
            preparationEndsAt: { lte: now },
          },
          select: { id: true },
        });

        expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledWith({
          where: {
            id: 'player-1',
            auctionId: 'auction-1',
            status: 'QUEUED',
            setNumber: 4,
          },
          data: {
            status: 'LIVE',
            biddingStartedAt: now,
            biddingEndsAt: new Date(now.getTime() + 30_000),
          },
        });

        expect(prisma.auction.updateMany).toHaveBeenCalledWith({
          where: {
            id: 'auction-1',
            status: 'ACTIVE',
            phase: 'SET_PREPARATION',
            currentSetNumber: 4,
            preparationEndsAt: auction.preparationEndsAt,
          },
          data: {
            phase: 'BIDDING',
            preparationEndsAt: null,
          },
        });

        expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();

        expect(gateway.emitAuctionStatus).toHaveBeenCalledWith(
          'auction-1',
          {
            status: 'ACTIVE',
            phase: 'BIDDING',
            auction: {
              id: 'auction-1',
              status: 'ACTIVE',
              phase: 'BIDDING',
              currentSetNumber: 4,
              preparationEndsAt: null,
            },
          },
        );

        expect(gateway.emitPlayerLive).toHaveBeenCalledOnce();

        expect(gateway.emitPlayerLive).toHaveBeenCalledWith(
          'auction-1',
          {
            phase: 'BIDDING',
            player: live,
            biddingEndsAt: new Date(now.getTime() + 30_000),
          },
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('does nothing when no expired candidates exist', async () => {
    const { service, prisma, gateway } = preparationSetup();

    prisma.auction.findMany.mockResolvedValue([]);

    await service.processExpiredPreparationTimers();

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
    expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
  });

  it.each([
    ['paused auction', { status: 'PAUSED' }],
    ['completed auction', { status: 'COMPLETED' }],
    ['cancelled auction', { status: 'CANCELLED' }],
    ['draft auction', { status: 'DRAFT' }],
    ['already bidding', { phase: 'BIDDING' }],
    ['idle auction', { phase: 'IDLE' }],
    ['finished auction', { phase: 'FINISHED' }],
    ['missing deadline', { preparationEndsAt: null }],
    ['missing auction', null],
  ] as const)('skips stale candidate: %s', async (_, changes) => {
    const { service, prisma, gateway, auction } =
      preparationSetup();

    prisma.auction.findUnique.mockResolvedValue(
      changes === null ? null : { ...auction, ...changes },
    );

    await service.processExpiredPreparationTimers();

    expect(prisma.auctionPlayer.findFirst).not.toHaveBeenCalled();
    expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(prisma.auction.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
    expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
  });

  it('rechecks an extended deadline after acquiring the lock', async () => {
    vi.useFakeTimers();

    try {
      const { service, prisma, gateway, auction, now } =
        preparationSetup();

      vi.setSystemTime(now);

      auction.preparationEndsAt =
        new Date(now.getTime() + 1000);

      await service.processExpiredPreparationTimers();

      expect(prisma.$queryRaw).toHaveBeenCalledOnce();
      expect(prisma.auctionPlayer.findFirst).not.toHaveBeenCalled();
      expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
      expect(prisma.auction.updateMany).not.toHaveBeenCalled();
      expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
      expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    'missing set',
    'existing LIVE player',
    'empty queue',
    'incorrect next set',
  ])('rejects invalid preparation state: %s', async scenario => {
    const { service, prisma, gateway, auction, queued, live } =
      preparationSetup();

    const { Logger } = await import('@nestjs/common');

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      if (scenario === 'missing set') {
        prisma.auction.findUnique.mockResolvedValue({
          ...auction,
          currentSetNumber: null,
        });
      }

      if (scenario === 'existing LIVE player') {
        prisma.auctionPlayer.findFirst.mockResolvedValueOnce(live);
      }

      if (scenario === 'empty queue') {
        prisma.auctionPlayer.findFirst
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null);
      }

      if (scenario === 'incorrect next set') {
        prisma.auctionPlayer.findFirst
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ ...queued, setNumber: 7 });
      }

      await service.processExpiredPreparationTimers();

      expect(errorLog).toHaveBeenCalledOnce();
      expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
      expect(prisma.auction.updateMany).not.toHaveBeenCalled();
      expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
      expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
    }
  });

  it.each([
    'player update',
    'auction update',
    'player reload',
  ])('does not broadcast after failed %s', async scenario => {
    const { service, prisma, gateway } = preparationSetup();

    const { Logger } = await import('@nestjs/common');

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      if (scenario === 'player update') {
        prisma.auctionPlayer.updateMany.mockResolvedValue({ count: 0 });
      }

      if (scenario === 'auction update') {
        prisma.auction.updateMany.mockResolvedValue({ count: 0 });
      }

      if (scenario === 'player reload') {
        prisma.auctionPlayer.findUnique.mockResolvedValue(null);
      }

      await service.processExpiredPreparationTimers();

      expect(errorLog).toHaveBeenCalledOnce();
      expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
      expect(gateway.emitPlayerLive).not.toHaveBeenCalled();

      if (scenario === 'player update') {
        expect(prisma.auction.updateMany).not.toHaveBeenCalled();
      }

      if (scenario === 'auction update') {
        expect(prisma.auctionPlayer.findUnique).not.toHaveBeenCalled();
      }
    } finally {
      errorLog.mockRestore();
    }
  });

  it('acquires the auction lock before reading preparation state', async () => {
    const { service, prisma } = preparationSetup();

    await service.processExpiredPreparationTimers();

    expect(prisma.$executeRaw.mock.calls[0][0][0])
      .toBe("SET LOCAL lock_timeout = '3s'");

    expect(String(prisma.$queryRaw.mock.calls[0][0]))
      .toContain('FROM "Auction"');

    expect(String(prisma.$queryRaw.mock.calls[0][0]))
      .toContain('FOR UPDATE');

    expect(prisma.$executeRaw.mock.invocationCallOrder[0])
      .toBeLessThan(prisma.$queryRaw.mock.invocationCallOrder[0]);

    expect(prisma.$queryRaw.mock.invocationCallOrder[0])
      .toBeLessThan(prisma.auction.findUnique.mock.invocationCallOrder[0]);
  });

  it('broadcasts both events only after transaction completion', async () => {
    const { service, prisma, gateway } = preparationSetup();

    let committed = false;

    prisma.$transaction.mockImplementation(async callback => {
      const result = await callback(prisma);

      expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
      expect(gateway.emitPlayerLive).not.toHaveBeenCalled();

      committed = true;
      return result;
    });

    gateway.emitAuctionStatus.mockImplementation(() => {
      expect(committed).toBe(true);
    });

    gateway.emitPlayerLive.mockImplementation(() => {
      expect(committed).toBe(true);
    });

    await service.processExpiredPreparationTimers();

    expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
    expect(gateway.emitPlayerLive).toHaveBeenCalledOnce();
  });

  it.each([
    ['direct lock timeout', 'P2010', { code: '55P03' }],
    ['nested lock timeout', 'P2010', {
      driverAdapterError: {
        cause: { originalCode: '55P03' },
      },
    }],
    ['direct serialization conflict', 'P2010', {
      code: '40001',
    }],
    ['nested serialization conflict', 'P2010', {
      driverAdapterError: {
        cause: { originalCode: '40001' },
      },
    }],
    ['direct deadlock conflict', 'P2010', {
      code: '40P01',
    }],
    ['nested deadlock conflict', 'P2010', {
      driverAdapterError: {
        cause: { originalCode: '40P01' },
      },
    }],
    ['Prisma write conflict', 'P2034', {}],
  ] as const)(
    'defers preparation expiry for %s',
    async (_, code, meta) => {
      const { service, prisma, gateway } = preparationSetup();

      const { Prisma } = await import(
        '../../generated/prisma/client.js'
      );

      const { Logger } = await import('@nestjs/common');

      const warn = vi.spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});

      const errorLog = vi.spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});

      try {
        prisma.$queryRaw.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError(
            'Preparation concurrency conflict',
            {
              code,
              clientVersion: '7.10.1',
              meta,
            },
          ),
        );

        await expect(service.processExpiredPreparationTimers())
          .resolves.toBeUndefined();

        expect(warn).toHaveBeenCalledOnce();

        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(
            'Preparation expiry deferred due to database contention',
          ),
        );

        expect(errorLog).not.toHaveBeenCalled();
        expect(prisma.$transaction).toHaveBeenCalledOnce();
        expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
        expect(prisma.auction.updateMany).not.toHaveBeenCalled();
        expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
        expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
        errorLog.mockRestore();
      }
    },
  );

  it.each([
    ['unique constraint error', '23505'],
    ['SQL syntax error', '42601'],
  ])(
    'logs unexpected preparation database errors: %s',
    async (_, code) => {
      const { service, prisma, gateway } = preparationSetup();

      const { Prisma } = await import(
        '../../generated/prisma/client.js'
      );

      const { Logger } = await import('@nestjs/common');

      const warn = vi.spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});

      const errorLog = vi.spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});

      try {
        prisma.$queryRaw.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError(
            'Unexpected preparation database error',
            {
              code: 'P2010',
              clientVersion: '7.10.1',
              meta: { code },
            },
          ),
        );

        await service.processExpiredPreparationTimers();

        expect(errorLog).toHaveBeenCalledOnce();

        expect(errorLog).toHaveBeenCalledWith(
          expect.stringContaining('Preparation expiry failed'),
        );

        expect(warn).not.toHaveBeenCalled();
        expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
        expect(prisma.auction.updateMany).not.toHaveBeenCalled();
        expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
        expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
        errorLog.mockRestore();
      }
    },
  );

  it('logs unexpected non-Prisma preparation errors', async () => {
    const { service, prisma, gateway } = preparationSetup();

    const { Logger } = await import('@nestjs/common');

    const warn = vi.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      prisma.$transaction.mockRejectedValueOnce(
        new Error('Unexpected preparation failure'),
      );

      await service.processExpiredPreparationTimers();

      expect(errorLog).toHaveBeenCalledOnce();

      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('Unexpected preparation failure'),
      );

      expect(warn).not.toHaveBeenCalled();
      expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
      expect(prisma.auction.updateMany).not.toHaveBeenCalled();
      expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
      expect(gateway.emitPlayerLive).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      errorLog.mockRestore();
    }
  });

  it('recovers preparation exactly once after database contention', async () => {
    const { service, prisma, gateway, auction, now } =
      preparationSetup();

    const { Prisma } = await import(
      '../../generated/prisma/client.js'
    );

    const { Logger } = await import('@nestjs/common');

    const warn = vi.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    vi.useFakeTimers();
    vi.setSystemTime(now);

    try {
      prisma.$queryRaw.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError(
          'Temporary preparation lock timeout',
          {
            code: 'P2010',
            clientVersion: '7.10.1',
            meta: { code: '55P03' },
          },
        ),
      );

      await service.processExpiredPreparationTimers();

      expect(warn).toHaveBeenCalledOnce();
      expect(prisma.auctionPlayer.updateMany).not.toHaveBeenCalled();
      expect(prisma.auction.updateMany).not.toHaveBeenCalled();
      expect(gateway.emitAuctionStatus).not.toHaveBeenCalled();
      expect(gateway.emitPlayerLive).not.toHaveBeenCalled();

      const retryTime = new Date(now.getTime() + 4000);
      vi.setSystemTime(retryTime);

      await service.processExpiredPreparationTimers();

      expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            status: 'LIVE',
            biddingStartedAt: retryTime,
            biddingEndsAt: new Date(retryTime.getTime() + 30_000),
          },
        }),
      );

      prisma.auction.findUnique.mockResolvedValue({
        ...auction,
        phase: 'BIDDING',
        preparationEndsAt: null,
      });

      await service.processExpiredPreparationTimers();

      expect(prisma.$transaction).toHaveBeenCalledTimes(3);
      expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledOnce();
      expect(prisma.auction.updateMany).toHaveBeenCalledOnce();
      expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
      expect(gateway.emitPlayerLive).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
      expect(errorLog).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
      errorLog.mockRestore();
    }
  });

  it('continues processing other preparations after contention', async () => {
    const { service, prisma, gateway } = preparationSetup();

    const { Prisma } = await import(
      '../../generated/prisma/client.js'
    );

    const { Logger } = await import('@nestjs/common');

    const warn = vi.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      prisma.auction.findMany.mockResolvedValue([
        { id: 'blocked-auction' },
        { id: 'auction-1' },
      ]);

      prisma.$queryRaw.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError(
          'Temporary preparation lock timeout',
          {
            code: 'P2010',
            clientVersion: '7.10.1',
            meta: { code: '55P03' },
          },
        ),
      );

      await service.processExpiredPreparationTimers();

      expect(prisma.$transaction).toHaveBeenCalledTimes(2);

      expect(warn).toHaveBeenCalledOnce();

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('blocked-auction'),
      );

      expect(errorLog).not.toHaveBeenCalled();
      expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledOnce();
      expect(prisma.auction.updateMany).toHaveBeenCalledOnce();

      expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();

      expect(gateway.emitAuctionStatus).toHaveBeenCalledWith(
        'auction-1',
        expect.objectContaining({ phase: 'BIDDING' }),
      );

      expect(gateway.emitPlayerLive).toHaveBeenCalledOnce();

      expect(gateway.emitPlayerLive).toHaveBeenCalledWith(
        'auction-1',
        expect.objectContaining({ phase: 'BIDDING' }),
      );
    } finally {
      warn.mockRestore();
      errorLog.mockRestore();
    }
  });

  it('does not activate the same preparation twice', async () => {
    const { service, prisma, gateway, auction } =
      preparationSetup();

    await service.processExpiredPreparationTimers();

    prisma.auction.findUnique.mockResolvedValue({
      ...auction,
      phase: 'BIDDING',
      preparationEndsAt: null,
    });

    await service.processExpiredPreparationTimers();

    expect(prisma.auctionPlayer.updateMany).toHaveBeenCalledOnce();
    expect(prisma.auction.updateMany).toHaveBeenCalledOnce();
    expect(gateway.emitAuctionStatus).toHaveBeenCalledOnce();
    expect(gateway.emitPlayerLive).toHaveBeenCalledOnce();
  });
});

describe('Common auction timer scheduler', () => {
  function schedulerSetup() {
    const service = new AuctionsService(
      {} as any,
      {} as any,
    );

    const bidding = vi.spyOn(
      service,
      'processExpiredBiddingTimers',
    ).mockResolvedValue(undefined);

    const preparation = vi.spyOn(
      service,
      'processExpiredPreparationTimers',
    ).mockResolvedValue(undefined);

    return { service, bidding, preparation };
  }

  it('runs both timer processors successfully', async () => {
    const { service, bidding, preparation } = schedulerSetup();

    await expect(service.processAuctionTimers())
      .resolves.toBeUndefined();

    expect(bidding).toHaveBeenCalledOnce();
    expect(preparation).toHaveBeenCalledOnce();
  });

  it('gives bidding expiry processing priority', async () => {
    const { service, bidding, preparation } = schedulerSetup();

    await service.processAuctionTimers();

    expect(bidding.mock.invocationCallOrder[0])
      .toBeLessThan(preparation.mock.invocationCallOrder[0]);
  });

  it('waits for bidding processing before starting preparation', async () => {
    const { service, bidding, preparation } = schedulerSetup();

    let releaseBidding!: () => void;

    bidding.mockImplementationOnce(
      () => new Promise<void>(resolve => {
        releaseBidding = resolve;
      }),
    );

    const cycle = service.processAuctionTimers();

    expect(bidding).toHaveBeenCalledOnce();
    expect(preparation).not.toHaveBeenCalled();

    releaseBidding();

    await cycle;

    expect(preparation).toHaveBeenCalledOnce();
  });

  it('continues preparation processing after bidding failure', async () => {
    const { service, bidding, preparation } = schedulerSetup();

    const { Logger } = await import('@nestjs/common');

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      bidding.mockRejectedValueOnce(
        new Error('Bidding discovery failed'),
      );

      await expect(service.processAuctionTimers())
        .resolves.toBeUndefined();

      expect(bidding).toHaveBeenCalledOnce();
      expect(preparation).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledOnce();

      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('Bidding timer processor failed'),
      );

      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('Bidding discovery failed'),
      );
    } finally {
      errorLog.mockRestore();
    }
  });

  it('handles preparation processor failure', async () => {
    const { service, bidding, preparation } = schedulerSetup();

    const { Logger } = await import('@nestjs/common');

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      preparation.mockRejectedValueOnce(
        new Error('Preparation discovery failed'),
      );

      await expect(service.processAuctionTimers())
        .resolves.toBeUndefined();

      expect(bidding).toHaveBeenCalledOnce();
      expect(preparation).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledOnce();

      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('Preparation timer processor failed'),
      );

      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('Preparation discovery failed'),
      );
    } finally {
      errorLog.mockRestore();
    }
  });

  it('handles failures from both processors independently', async () => {
    const { service, bidding, preparation } = schedulerSetup();

    const { Logger } = await import('@nestjs/common');

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      bidding.mockRejectedValueOnce(
        new Error('Bidding failure'),
      );

      preparation.mockRejectedValueOnce(
        new Error('Preparation failure'),
      );

      await expect(service.processAuctionTimers())
        .resolves.toBeUndefined();

      expect(bidding).toHaveBeenCalledOnce();
      expect(preparation).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledTimes(2);

      expect(errorLog).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('Bidding timer processor failed'),
      );

      expect(errorLog).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('Preparation timer processor failed'),
      );
    } finally {
      errorLog.mockRestore();
    }
  });

  it('recovers on the next scheduler cycle after processor failures', async () => {
    const { service, bidding, preparation } = schedulerSetup();

    const { Logger } = await import('@nestjs/common');

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      bidding.mockRejectedValueOnce(
        new Error('Temporary bidding failure'),
      );

      preparation.mockRejectedValueOnce(
        new Error('Temporary preparation failure'),
      );

      await service.processAuctionTimers();

      expect(errorLog).toHaveBeenCalledTimes(2);

      errorLog.mockClear();

      await expect(service.processAuctionTimers())
        .resolves.toBeUndefined();

      expect(bidding).toHaveBeenCalledTimes(2);
      expect(preparation).toHaveBeenCalledTimes(2);
      expect(errorLog).not.toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
    }
  });

  it('handles non-Error exceptions from both processors', async () => {
    const { service, bidding, preparation } = schedulerSetup();

    const { Logger } = await import('@nestjs/common');

    const errorLog = vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    try {
      bidding.mockRejectedValueOnce('Raw bidding error');
      preparation.mockRejectedValueOnce('Raw preparation error');

      await expect(service.processAuctionTimers())
        .resolves.toBeUndefined();

      expect(errorLog).toHaveBeenCalledTimes(2);

      expect(errorLog).toHaveBeenNthCalledWith(
        1,
        'Bidding timer processor failed: Raw bidding error',
      );

      expect(errorLog).toHaveBeenNthCalledWith(
        2,
        'Preparation timer processor failed: Raw preparation error',
      );
    } finally {
      errorLog.mockRestore();
    }
  });
});
