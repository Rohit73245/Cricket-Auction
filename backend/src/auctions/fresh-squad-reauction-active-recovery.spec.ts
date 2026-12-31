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
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import type {
  AuthorizedAuctionActor,
} from './auction-transactional-authorization.js';

import {
  readLockedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  readLockedAuthorizedActiveFreshSquadReauction,
} from './fresh-squad-reauction-active-recovery.js';

vi.mock('./fresh-squad-reauction-eligibility-prisma.js', () => ({
  readLockedFreshSquadReauctionEligibility: vi.fn(),
}));

const eligibility = vi.mocked(
  readLockedFreshSquadReauctionEligibility,
);

const uuid = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const AUCTION = uuid(1);
const USER = uuid(2);
const SESSION = uuid(3);
const ROUND = uuid(4);
const ATTEMPT = uuid(5);
const PLAYER = uuid(6);
const TEAM = uuid(7);
const BID = uuid(8);

const NOW = Date.parse('2026-12-31T09:00:00.000Z');
const DEADLINE = NOW + 18000;

type Verified = Awaited<ReturnType<
  typeof readLockedFreshSquadReauctionEligibility
>>;

function fixture() {
  const authenticated = {
    identity: {
      userId: USER,
      sessionId: SESSION,
      expiresAt: Math.floor(NOW / 1000) + 3600,
    },
  } as unknown as AuthenticatedSession;

  const actor = {
    auctionId: AUCTION,
    permission: 'WATCH',
    teamId: null,
    userId: USER,
    sessionId: SESSION,
    emailVerified: true,
    sessionExpiresAt: NOW + 3600000,
  };

  const round = {
    id: ROUND,
    auctionId: AUCTION,
    status: 'ACTIVE',
    startedAt: new Date(NOW - 60000),
    finalizedAt: new Date(NOW - 120000),
    completedAt: null,
  };

  const queue = {
    auctionId: AUCTION,
    roundId: ROUND,
    liveAttemptId: ATTEMPT,
    auctionPlayerId: PLAYER,
    biddingStartedAtMs: NOW - 12000,
    biddingEndsAtMs: DEADLINE,
    expired: false,
  };

  const bids = {
    auctionId: AUCTION,
    attemptId: ATTEMPT,
    auctionPlayerId: PLAYER,
    leadingBidId: BID,
    leadingTeamId: TEAM,
    highestBid: '3000000.00',
    highestBidMinor: 300000000n,
    validBidCount: 2,
  };

  const live = {
    auctionId: AUCTION,
    roundId: ROUND,
    liveAttemptId: ATTEMPT,
    auctionPlayerId: PLAYER,
    leadingTeamId: TEAM,
    highestBid: '3000000.00',
    expired: false,
    queue,
    bids,
  };

  const verified = {
    auctionId: AUCTION,
    activeState: live,
    trustedTeams: [{ privateAmount: 100n }],
  };

  const db = {
    reauctionRound: {
      findMany: vi.fn().mockResolvedValue([round]),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  eligibility.mockResolvedValue(
    verified as unknown as Verified,
  );

  const run = () =>
    readLockedAuthorizedActiveFreshSquadReauction(
      tx,
      authenticated,
      actor as unknown as AuthorizedAuctionActor,
      AUCTION,
    );

  return {
    authenticated,
    actor,
    round,
    queue,
    bids,
    live,
    verified,
    db,
    tx,
    run,
  };
}

describe('Active WATCH reauction recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the verified active timer and leading bid', async () => {
    const f = fixture();

    expect(await f.run()).toEqual({
      auctionId: AUCTION,
      roundId: ROUND,
      attemptId: ATTEMPT,
      auctionPlayerId: PLAYER,
      status: 'ACTIVE',
      phase: 'BIDDING',
      emergencyPausedAt: null,
      remainingMs: 18000,
      biddingEndsAt: new Date(DEADLINE).toISOString(),
      preparationEndsAt: null,
      leadingBidId: BID,
      leadingTeamId: TEAM,
      highestBid: '3000000.00',
      validBidCount: 2,
      expired: false,
      canAdvance: false,
    });
  });

  it('uses the existing locked eligibility reader', async () => {
    const f = fixture();

    await f.run();

    expect(eligibility).toHaveBeenCalledWith(
      f.tx, AUCTION, undefined, ROUND,
    );

    expect(f.db.reauctionRound.findMany)
      .toHaveBeenCalledWith({
        where: {
          auctionId: AUCTION,
          status: 'ACTIVE',
        },
        take: 2,
      });
  });

  it('does not reset the timer after reconnect', async () => {
    const f = fixture();

    const before = await f.run();

    vi.setSystemTime(NOW + 5000);

    const after = await f.run();

    expect(after.remainingMs).toBe(13000);
    expect(after.biddingEndsAt).toBe(before.biddingEndsAt);
  });

  it('reports an expired timer without settling or advancing', async () => {
    const f = fixture();

    vi.setSystemTime(DEADLINE + 1000);

    expect(await f.run()).toMatchObject({
      remainingMs: 0,
      expired: true,
      canAdvance: false,
    });
  });

  it('supports active attempts without bids', async () => {
    const f = fixture();

    Object.assign(f.live, {
      leadingTeamId: null,
      highestBid: null,
    });

    Object.assign(f.bids, {
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
      highestBidMinor: null,
      validBidCount: 0,
    });

    expect(await f.run()).toMatchObject({
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
      validBidCount: 0,
    });
  });

  it('returns frozen JSON-safe public data', async () => {
    const f = fixture();
    const result = await f.run();

    expect(Object.isFrozen(result)).toBe(true);
    expect(result).not.toHaveProperty('trustedTeams');
    expect(result).not.toHaveProperty('highestBidMinor');
    expect(result).not.toHaveProperty('activeState');
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it.each([
    { permission: 'CONTROL' },
    { permission: 'BID' },
    { auctionId: uuid(99) },
    { userId: uuid(99) },
    { sessionId: uuid(99) },
    { teamId: TEAM },
    { emailVerified: false },
    { sessionExpiresAt: NOW },
  ])('rejects invalid WATCH authority %j', async patch => {
    const f = fixture();

    Object.assign(f.actor, patch);

    await expect(f.run()).rejects.toThrow();

    expect(f.db.reauctionRound.findMany)
      .not.toHaveBeenCalled();

    expect(eligibility).not.toHaveBeenCalled();
  });

  it('rejects missing active rounds', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([]);

    await expect(f.run()).rejects.toThrow();

    expect(eligibility).not.toHaveBeenCalled();
  });

  it('rejects multiple active rounds', async () => {
    const f = fixture();

    f.db.reauctionRound.findMany.mockResolvedValue([
      f.round,
      { ...f.round, id: uuid(99) },
    ]);

    await expect(f.run()).rejects.toThrow();
  });

  it.each([
    { id: 'invalid' },
    { auctionId: uuid(99) },
    { status: 'COMPLETED' },
    { startedAt: null },
    { finalizedAt: null },
    { completedAt: new Date(NOW) },
  ])('rejects invalid round state %j', async patch => {
    const f = fixture();

    Object.assign(f.round, patch);

    await expect(f.run()).rejects.toThrow();

    expect(eligibility).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: uuid(99) },
    { roundId: uuid(99) },
    { liveAttemptId: uuid(99) },
    { auctionPlayerId: uuid(99) },
    { leadingTeamId: uuid(99) },
    { highestBid: '4000000.00' },
  ])('rejects inconsistent live state %j', async patch => {
    const f = fixture();

    Object.assign(f.live, patch);

    await expect(f.run()).rejects.toThrow();
  });

  it.each([
    { auctionId: uuid(99) },
    { roundId: uuid(99) },
    { liveAttemptId: uuid(99) },
    { auctionPlayerId: uuid(99) },
    { biddingStartedAtMs: NOW + 1 },
    { biddingEndsAtMs: NOW + 30001 },
    { biddingEndsAtMs: NOW - 12001 },
    { biddingEndsAtMs: NaN },
  ])('rejects inconsistent queue state %j', async patch => {
    const f = fixture();

    Object.assign(f.queue, patch);

    await expect(f.run()).rejects.toThrow();
  });

  it.each([
    { auctionId: uuid(99) },
    { attemptId: uuid(99) },
    { auctionPlayerId: uuid(99) },
    { leadingBidId: null },
    { leadingBidId: 'invalid' },
    { validBidCount: -1 },
    { validBidCount: 0 },
    { validBidCount: 1.5 },
  ])('rejects inconsistent bid state %j', async patch => {
    const f = fixture();

    Object.assign(f.bids, patch);

    await expect(f.run()).rejects.toThrow();
  });

  it('rejects missing verified active state', async () => {
    const f = fixture();

    Object.assign(f.verified, {
      activeState: null,
    });

    await expect(f.run()).rejects.toThrow();
  });

  it('rejects cross-auction reconciliation', async () => {
    const f = fixture();

    f.verified.auctionId = uuid(99);

    await expect(f.run()).rejects.toThrow();
  });

  it('fails closed when eligibility rejects', async () => {
    const f = fixture();

    eligibility.mockRejectedValue(
      new Error('Reconciliation failed'),
    );

    await expect(f.run()).rejects.toThrow(
      'Reconciliation failed',
    );
  });

  it('rechecks authority after eligibility verification', async () => {
    const f = fixture();

    eligibility.mockImplementation(async () => {
      vi.setSystemTime(NOW + 3600001);

      return f.verified as unknown as Verified;
    });

    await expect(f.run()).rejects.toThrow();
  });
});
