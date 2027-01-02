import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaClient } from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  rules: vi.fn(),
}));

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: mocks.authorize,
}));

vi.mock('./fully-customised-live-rules.js', () => ({
  resolveFullyCustomisedFreshSquadLiveRules: mocks.rules,
}));

import {
  activateAuthorizedCustomFreshSquadAuction,
} from './fully-customised-fresh-squad-activation.js';

describe('Custom Fresh Squad transactional activation', () => {
  const id = '11111111-1111-4111-8111-111111111111';

  const authenticated = {
    identity: {
      userId: 'host',
      sessionId: 'session',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    },
  } as unknown as AuthenticatedSession;

  const authority = () => ({
    auctionId: id,
    permission: 'START',
    emailVerified: true,
    userId: 'host',
    sessionId: 'session',
    sessionExpiresAt: Date.now() + 3600000,
  });

  const auction = () => ({
    id,
    hostUserId: 'host',
    mode: 'CUSTOM',
    format: 'FRESH_SQUAD',
    status: 'DRAFT',
    phase: 'IDLE',
    queueMode: 'ALL_PLAYERS',
    configurationLockedAt: new Date(),
    queueFinalizedAt: new Date(),
    currentSetNumber: null,
    preparationEndsAt: null,
  });

  const player = (n: number) => ({
    id: `entry-${n}`,
    playerId: `player-${n}`,
    queueOrder: n,
    status: 'QUEUED',
    teamId: null,
    soldPrice: null,
    biddingStartedAt: null,
    biddingEndsAt: null,
    completedAt: null,
    officialSerial: null,
    setNumber: null,
    setCode: null,
    setAssignmentSource: null,
  });

  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    auction: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    bid: { count: vi.fn() },
    auctionRetainedPlayer: { count: vi.fn() },
    auctionTeam: { findMany: vi.fn() },
    auctionPlayer: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn(),
    },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  const activate = () =>
    activateAuthorizedCustomFreshSquadAuction(
      prisma,
      authenticated,
      id,
    );

  const noMutation = () => {
    expect(tx.auction.updateMany).not.toHaveBeenCalled();
    expect(tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mocks.authorize.mockResolvedValue(authority());
    mocks.rules.mockResolvedValue({});

    tx.$executeRaw.mockResolvedValue(0);

    tx.$queryRaw.mockResolvedValue([
      { teamsMatch: true, playersMatch: true },
    ]);

    tx.auction.findUnique.mockResolvedValue(auction());
    tx.auction.updateMany.mockReset();
    tx.auction.updateMany.mockResolvedValue({ count: 1 });

    tx.bid.count.mockResolvedValue(0);
    tx.auctionRetainedPlayer.count.mockResolvedValue(0);

    tx.auctionTeam.findMany.mockResolvedValue([
      {
        totalPurse: 1000,
        remainingPurse: { equals: () => true },
      },
      {
        totalPurse: 1000,
        remainingPurse: { equals: () => true },
      },
    ]);

    tx.auctionPlayer.findMany.mockResolvedValue([
      player(1),
      player(2),
    ]);

    tx.auctionPlayer.updateMany.mockResolvedValue({ count: 1 });

    tx.auctionPlayerAllocation.findMany.mockResolvedValue([
      { playerId: 'player-1', allocationType: 'AUCTION_POOL' },
      { playerId: 'player-2', allocationType: 'AUCTION_POOL' },
    ]);
  });

  it('activates All Players using the shared transition', async () => {
    const result = await activate();

    expect(result.status).toBe('ACTIVE');
    expect(result.phase).toBe('BIDDING');
    expect(result.livePlayerId).toBe('entry-1');

    expect(mocks.authorize).toHaveBeenCalledWith(
      tx,
      authenticated,
      { auctionId: id, permission: 'START' },
    );

    expect(mocks.rules).toHaveBeenCalledWith(tx, id);

    expect(tx.auction.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.auctionPlayer.updateMany).toHaveBeenCalledTimes(1);

    expect(
      tx.auction.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      tx.auctionPlayer.updateMany.mock.invocationCallOrder[0]!,
    );

    expect(
      tx.auctionPlayer.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      tx.auction.updateMany.mock.invocationCallOrder[1]!,
    );

    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: 'Serializable',
      }),
    );
  });

  it('starts Set-wise preparation without a LIVE player', async () => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction(),
      queueMode: 'SET_WISE',
    });

    tx.auctionPlayer.findMany.mockResolvedValue([
      {
        ...player(1),
        setNumber: 1,
        setCode: 'Batters',
        setAssignmentSource: 'CUSTOM_HOST',
      },
      {
        ...player(2),
        setNumber: 2,
        setCode: 'Bowlers',
        setAssignmentSource: 'CUSTOM_HOST',
      },
    ]);

    const result = await activate();

    expect(result.phase).toBe('SET_PREPARATION');
    expect(result.currentSetNumber).toBe(1);
    expect(result.livePlayerId).toBeNull();
    expect(result.preparationEndsAt).not.toBeNull();

    expect(tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it('rejects unauthorized activation', async () => {
    mocks.authorize.mockRejectedValueOnce(
      new Error('Unauthorized'),
    );

    await expect(activate()).rejects.toThrow('Unauthorized');
    noMutation();
  });

  it.each([
    ['emailVerified', false],
    ['permission', 'WATCH'],
    ['userId', 'other-user'],
    ['sessionId', 'other-session'],
    ['sessionExpiresAt', 0],
  ])('rejects invalid authority field %s', async (field, value) => {
    mocks.authorize.mockResolvedValue({
      ...authority(),
      [field]: value,
    });

    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it.each([
    ['hostUserId', 'other-host'],
    ['mode', 'EXISTING_LEAGUE'],
    ['format', 'CUSTOM_RETENTION'],
    ['status', 'ACTIVE'],
    ['phase', 'BIDDING'],
    ['configurationLockedAt', null],
    ['queueFinalizedAt', null],
    ['queueMode', null],
  ])('rejects incompatible auction field %s', async (field, value) => {
    tx.auction.findUnique.mockResolvedValue({
      ...auction(),
      [field]: value,
    });

    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it('rejects invalid authoritative live rules', async () => {
    mocks.rules.mockRejectedValueOnce(
      new Error('Invalid rules'),
    );

    await expect(activate()).rejects.toThrow('Invalid rules');
    noMutation();
  });

  it('rejects existing bids', async () => {
    tx.bid.count.mockResolvedValue(1);
    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it('rejects retained players in Fresh Squad', async () => {
    tx.auctionRetainedPlayer.count.mockResolvedValue(1);
    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it('rejects an incorrect starting purse', async () => {
    tx.auctionTeam.findMany.mockResolvedValue([
      {
        totalPurse: 1000,
        remainingPurse: { equals: () => false },
      },
      {
        totalPurse: 1000,
        remainingPurse: { equals: () => true },
      },
    ]);

    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it.each([
    { teamsMatch: false, playersMatch: true },
    { teamsMatch: true, playersMatch: false },
  ])('rejects mismatched initialization provenance', async row => {
    tx.$queryRaw.mockResolvedValue([row]);
    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it('rejects missing initialization provenance', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it.each([
    ['queueOrder', 4],
    ['status', 'SOLD'],
    ['teamId', 'team'],
    ['soldPrice', 100],
    ['setNumber', 1],
    ['officialSerial', 1],
  ])('rejects invalid queued player field %s', async (field, value) => {
    tx.auctionPlayer.findMany.mockResolvedValue([
      { ...player(1), [field]: value },
      player(2),
    ]);

    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it('rejects missing player allocations', async () => {
    tx.auctionPlayerAllocation.findMany.mockResolvedValue([]);
    await expect(activate()).rejects.toThrow();
    noMutation();
  });

  it('rejects a failed parent activation update', async () => {
    tx.auction.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(activate()).rejects.toThrow();

    expect(tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a failed first-player update', async () => {
    tx.auctionPlayer.updateMany.mockResolvedValue({ count: 0 });

    await expect(activate()).rejects.toThrow();

    expect(tx.auction.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rejects a failed final phase transition', async () => {
    tx.auction.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(activate()).rejects.toThrow();
  });
});
