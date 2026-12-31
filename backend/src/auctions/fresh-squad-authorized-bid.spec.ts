import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  validateOfficialFreshSquadBidTransaction,
} from './shared-auction-transactional-bid.js';

import {
  placeAuthorizedFreshSquadBid,
} from './fresh-squad-authorized-bid.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./shared-auction-transactional-bid.js', () => ({
  validateOfficialFreshSquadBidTransaction: vi.fn(),
}));

const AUCTION = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001';
const PLAYER = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002';
const TEAM = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000003';
const USER = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000004';
const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000005';
const BID = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000006';
const OTHER = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000007';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const DEADLINE = new Date(NOW.getTime() + 10000);

const authorize = vi.mocked(authorizeAuctionTransaction);
const validate = vi.mocked(
  validateOfficialFreshSquadBidTransaction,
);

function fixture() {
  const input = {
    auctionId: AUCTION,
    auctionPlayerId: PLAYER,
    teamId: TEAM,
    amount: 100,
  };

  const authenticated = {
    identity: {
      userId: USER,
      sessionId: SESSION,
      expiresAt: Math.floor(NOW.getTime() / 1000) + 60,
    },
  } as AuthenticatedSession;

  const actor = {
    auctionId: AUCTION,
    teamId: TEAM,
    permission: 'BID' as const,
    userId: USER,
    sessionId: SESSION,
    emailVerified: true,
    sessionExpiresAt: NOW.getTime() + 60000,
  };

  const auction = {
    id: AUCTION,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'ACTIVE',
    phase: 'BIDDING',
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
  };

  const live = {
    id: PLAYER,
    auctionId: AUCTION,
    status: 'LIVE',
    biddingEndsAt: DEADLINE,
  };

  const team = {
    id: TEAM,
    auctionId: AUCTION,
    ownerUserId: USER,
    squadCompletedAt: null,
    squadCompletionSource: null,
  };

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([{ id: PLAYER }]),
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
    },
    auctionPlayer: {
      findUnique: vi.fn().mockResolvedValue(live),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionTeam: {
      findUnique: vi.fn().mockResolvedValue(team),
    },
    bid: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({
        id: BID,
        auctionId: AUCTION,
        auctionPlayerId: PLAYER,
        teamId: TEAM,
        amount: { toString: () => '100' },
        status: 'VALID',
      }),
    },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  authorize.mockResolvedValue(actor);
  validate.mockResolvedValue(10000n);

  const run = () =>
    placeAuthorizedFreshSquadBid(
      prisma, authenticated, input,
    );

  const assertNoWrites = () => {
    expect(tx.bid.create).not.toHaveBeenCalled();
    expect(tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
  };

  return {
    input,
    authenticated,
    actor,
    auction,
    live,
    team,
    tx,
    prisma,
    transaction,
    run,
    assertNoWrites,
  };
}

describe('Authorized Fresh Squad bidding', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('authorizes and validates the same transaction', async () => {
    const f = fixture();

    await f.run();

    expect(authorize).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      f.authenticated,
      {
        auctionId: AUCTION,
        teamId: TEAM,
        permission: 'BID',
      },
    );

    expect(validate).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      f.input,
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

  it('persists a valid bid for the intended player', async () => {
    const f = fixture();

    await f.run();

    expect(f.tx.bid.create).toHaveBeenCalledWith({
      data: {
        auctionId: AUCTION,
        auctionPlayerId: PLAYER,
        teamId: TEAM,
        amount: 100,
        status: 'VALID',
        createdAt: NOW,
      },
      select: {
        id: true,
        auctionId: true,
        auctionPlayerId: true,
        teamId: true,
        amount: true,
        status: true,
      },
    });
  });

  it('resets the timer to exactly 30 seconds', async () => {
    const f = fixture();

    await f.run();

    expect(f.tx.auctionPlayer.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          id: PLAYER,
          auctionId: AUCTION,
          status: 'LIVE',
          biddingEndsAt: DEADLINE,
        },
        data: {
          biddingEndsAt: new Date(NOW.getTime() + 30000),
        },
      });
  });

  it('returns only allowlisted immutable metadata', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      bidId: BID,
      auctionId: AUCTION,
      auctionPlayerId: PLAYER,
      teamId: TEAM,
      amount: '100',
      biddingEndsAt:
        new Date(NOW.getTime() + 30000).toISOString(),
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    'auctionId',
    'auctionPlayerId',
    'teamId',
  ] as const)('rejects malformed %s', async key => {
    const f = fixture();

    f.input[key] = 'invalid';

    await expect(f.run()).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(f.transaction).not.toHaveBeenCalled();
    f.assertNoWrites();
  });

  it.each([
    0, -1, NaN, Infinity, -Infinity,
  ])('rejects invalid amount %s', async amount => {
    const f = fixture();

    f.input.amount = amount;

    await expect(f.run()).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(f.transaction).not.toHaveBeenCalled();
    f.assertNoWrites();
  });

  it('rejects authorization failure before state access', async () => {
    const f = fixture();

    authorize.mockRejectedValueOnce(
      new ForbiddenException(),
    );

    await expect(f.run()).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(f.tx.auction.findUnique).not.toHaveBeenCalled();
    f.assertNoWrites();
  });

  it.each([
    { auctionId: OTHER },
    { teamId: OTHER },
    { userId: OTHER },
    { sessionId: OTHER },
    { emailVerified: false },
    { sessionExpiresAt: NOW.getTime() },
  ])('rejects inconsistent authority %j', async patch => {
    const f = fixture();

    authorize.mockResolvedValueOnce({
      ...f.actor,
      ...patch,
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    f.assertNoWrites();
  });

  it.each([
    { format: null },
    { format: 'OFFICIAL_RETENTION' },
    { mode: 'FULLY_CUSTOMISED' },
    { status: 'DRAFT' },
    { status: 'PAUSED' },
    { status: 'COMPLETED' },
    { phase: 'SET_PREPARATION' },
    { phase: 'FINAL_REVIEW' },
    { emergencyPausedAt: NOW },
    { emergencyPauseRemainingMs: 5000 },
    { emergencyPausePhase: 'BIDDING' },
    { emergencyPausePlayerId: PLAYER },
  ])('rejects ineligible auction state %j', async patch => {
    const f = fixture();

    f.tx.auction.findUnique.mockResolvedValueOnce({
      ...f.auction,
      ...patch,
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(validate).not.toHaveBeenCalled();
    f.assertNoWrites();
  });

  it('rejects a missing auction', async () => {
    const f = fixture();

    f.tx.auction.findUnique.mockResolvedValueOnce(null);

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    f.assertNoWrites();
  });

  it.each([
    { rows: [] },
    { rows: [{ id: OTHER }] },
    { rows: [{ id: PLAYER }, { id: OTHER }] },
  ])('rejects invalid player lock results %j', async ({ rows }) => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValueOnce(rows);

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    f.assertNoWrites();
  });

  it.each([
    { auctionId: OTHER },
    { status: 'QUEUED' },
    { status: 'SOLD' },
    { status: 'UNSOLD' },
    { biddingEndsAt: null },
    { biddingEndsAt: NOW },
    { biddingEndsAt: new Date(NOW.getTime() - 1) },
  ])('rejects stale player state %j', async patch => {
    const f = fixture();

    f.tx.auctionPlayer.findUnique.mockResolvedValueOnce({
      ...f.live,
      ...patch,
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    f.assertNoWrites();
  });

  it.each([
    { ownerUserId: OTHER },
    { auctionId: OTHER },
  ])('rejects unauthorized team state %j', async patch => {
    const f = fixture();

    f.tx.auctionTeam.findUnique.mockResolvedValueOnce({
      ...f.team,
      ...patch,
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    f.assertNoWrites();
  });

  it.each([
    { squadCompletedAt: NOW },
    { squadCompletionSource: 'DECLARE' },
    {
      squadCompletedAt: NOW,
      squadCompletionSource: 'AUTO_MAXIMUM',
    },
  ])('rejects completed or inconsistent squads %j', async patch => {
    const f = fixture();

    f.tx.auctionTeam.findUnique.mockResolvedValueOnce({
      ...f.team,
      ...patch,
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    f.assertNoWrites();
  });

  it('rejects another bid from the leading team', async () => {
    const f = fixture();

    f.tx.bid.findFirst.mockResolvedValueOnce({
      teamId: TEAM,
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    f.assertNoWrites();
  });

  it('allows another eligible team to outbid the leader', async () => {
    const f = fixture();

    f.tx.bid.findFirst.mockResolvedValueOnce({
      teamId: OTHER,
    });

    await expect(f.run()).resolves.toMatchObject({
      teamId: TEAM,
      bidId: BID,
    });
  });

  it('propagates verified rule rejection without writes', async () => {
    const f = fixture();

    validate.mockRejectedValueOnce(
      new BadRequestException('Invalid bid increment'),
    );

    await expect(f.run()).rejects.toBeInstanceOf(
      BadRequestException,
    );

    f.assertNoWrites();
  });

  it('rejects a validated amount mismatch', async () => {
    const f = fixture();

    validate.mockResolvedValueOnce(9999n);

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    f.assertNoWrites();
  });

  it('rechecks timer expiry after rule validation', async () => {
    const f = fixture();

    validate.mockImplementationOnce(async () => {
      vi.setSystemTime(DEADLINE);
      return 10000n;
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    f.assertNoWrites();
  });

  it('rechecks session expiry after validation', async () => {
    const f = fixture();

    validate.mockImplementationOnce(async () => {
      vi.setSystemTime(
        new Date(NOW.getTime() + 60000),
      );
      return 10000n;
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    f.assertNoWrites();
  });

  it('does not reset the timer if bid persistence fails', async () => {
    const f = fixture();

    f.tx.bid.create.mockRejectedValueOnce(
      new Error('Persistence failure'),
    );

    await expect(f.run()).rejects.toThrow(
      'Persistence failure',
    );

    expect(f.tx.auctionPlayer.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a failed timer compare-and-set', async () => {
    const f = fixture();

    f.tx.auctionPlayer.updateMany.mockResolvedValueOnce({
      count: 0,
    });

    await expect(f.run()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(f.tx.bid.create).toHaveBeenCalledOnce();
  });

  it('propagates transaction failure without returning success', async () => {
    const f = fixture();

    f.transaction.mockRejectedValueOnce(
      new Error('Transaction aborted'),
    );

    await expect(f.run()).rejects.toThrow(
      'Transaction aborted',
    );

    f.assertNoWrites();
  });
});
