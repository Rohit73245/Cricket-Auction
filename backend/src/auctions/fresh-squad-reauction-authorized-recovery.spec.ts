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
  readLockedPausedFreshSquadReauction,
} from './fresh-squad-reauction-pause-recovery-prisma.js';

import {
  readLockedPausedFreshSquadReauctionEligibility,
} from './fresh-squad-reauction-eligibility-prisma.js';

import {
  readAuthorizedPausedFreshSquadReauction,
} from './fresh-squad-reauction-authorized-recovery.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./fresh-squad-reauction-pause-recovery-prisma.js', () => ({
  readLockedPausedFreshSquadReauction: vi.fn(),
}));

vi.mock('./fresh-squad-reauction-eligibility-prisma.js', () => ({
  readLockedPausedFreshSquadReauctionEligibility: vi.fn(),
}));

const authorize = vi.mocked(authorizeAuctionTransaction);
const recover = vi.mocked(readLockedPausedFreshSquadReauction);
const reconcile = vi.mocked(
  readLockedPausedFreshSquadReauctionEligibility,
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
const PAUSED = NOW - 60000;
const REMAINING = 17000;

type Actor = Awaited<ReturnType<typeof authorizeAuctionTransaction>>;
type Projection = Awaited<ReturnType<typeof readLockedPausedFreshSquadReauction>>;
type Verified = Awaited<ReturnType<
  typeof readLockedPausedFreshSquadReauctionEligibility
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
    userId: USER,
    sessionId: SESSION,
    permission: 'WATCH',
    teamId: null,
    emailVerified: true,
    sessionExpiresAt: NOW + 3600000,
  };

  const projection = {
    auctionId: AUCTION,
    roundId: ROUND,
    attemptId: ATTEMPT,
    auctionPlayerId: PLAYER,
    status: 'PAUSED',
    phase: 'BIDDING',
    emergencyPausedAt: new Date(PAUSED).toISOString(),
    remainingMs: REMAINING,
    biddingEndsAt: null,
    preparationEndsAt: null,
    leadingBidId: BID,
    leadingTeamId: TEAM,
    highestBid: '3000000.00',
    validBidCount: 2,
    canAdvance: false,
  };

  const live = {
    auctionId: AUCTION,
    roundId: ROUND,
    liveAttemptId: ATTEMPT,
    auctionPlayerId: PLAYER,
    expired: false,
    leadingTeamId: TEAM,
    highestBid: '3000000.00',
    bids: {
      leadingBidId: BID,
      validBidCount: 2,
    },
    queue: {
      biddingEndsAtMs: PAUSED + REMAINING,
    },
  };

  const verified = {
    auctionId: AUCTION,
    activeState: live,
    trustedTeams: [{ internalPurse: 100000n }],
    privateRequests: ['not-for-viewers'],
  };

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
  };

  const transaction = vi.fn(
    async (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  authorize.mockResolvedValue(actor as unknown as Actor);
  recover.mockResolvedValue(projection as unknown as Projection);
  reconcile.mockResolvedValue(verified as unknown as Verified);

  const run = () => readAuthorizedPausedFreshSquadReauction(
    prisma, authenticated, AUCTION,
  );

  return {
    authenticated,
    actor,
    projection,
    live,
    verified,
    tx,
    transaction,
    prisma,
    run,
  };
}

describe('WATCH-authorized paused reauction recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the exact frozen recovery projection', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual(f.projection);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses WATCH authorization and the same locked transaction', async () => {
    const f = fixture();

    await f.run();

    expect(authorize).toHaveBeenCalledWith(
      f.tx,
      f.authenticated,
      { auctionId: AUCTION, permission: 'WATCH' },
    );

    expect(recover).toHaveBeenCalledWith(f.tx, AUCTION);

    expect(reconcile).toHaveBeenCalledWith(
      f.tx, AUCTION, ROUND, new Date(PAUSED),
    );

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );

    expect(f.tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('preserves the frozen timer after a long disconnect', async () => {
    const f = fixture();

    const before = await f.run();

    vi.setSystemTime(NOW + 120000);

    expect(await f.run()).toEqual(before);
  });

  it('recovers a paused player without accepted bids', async () => {
    const f = fixture();

    Object.assign(f.projection, {
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
      validBidCount: 0,
    });

    Object.assign(f.live, {
      leadingTeamId: null,
      highestBid: null,
    });

    Object.assign(f.live.bids, {
      leadingBidId: null,
      validBidCount: 0,
    });

    expect(await f.run()).toMatchObject({
      leadingBidId: null,
      leadingTeamId: null,
      highestBid: null,
      validBidCount: 0,
      remainingMs: REMAINING,
    });
  });

  it('does not expose private requests or internal financial records', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).not.toHaveProperty('trustedTeams');
    expect(result).not.toHaveProperty('privateRequests');
    expect(result).not.toHaveProperty('activeState');
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it('rejects malformed auction identity before opening a transaction', async () => {
    const f = fixture();

    await expect(
      readAuthorizedPausedFreshSquadReauction(
        f.prisma, f.authenticated, 'invalid',
      ),
    ).rejects.toThrow();

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('does not read recovery data when WATCH authorization fails', async () => {
    const f = fixture();

    authorize.mockRejectedValue(new Error('Denied'));

    await expect(f.run()).rejects.toThrow('Denied');

    expect(recover).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: uuid(99) },
    { permission: 'CONTROL' },
    { permission: 'BID' },
    { teamId: TEAM },
    { emailVerified: false },
    { userId: uuid(99) },
    { sessionId: uuid(99) },
    { sessionExpiresAt: NOW },
    { sessionExpiresAt: NaN },
  ])('rejects invalid authority %j', async patch => {
    const f = fixture();

    Object.assign(f.actor, patch);

    await expect(f.run()).rejects.toThrow();

    expect(recover).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('rejects expired authentication evidence', async () => {
    const f = fixture();

    Object.assign(f.authenticated.identity, {
      expiresAt: Math.floor(NOW / 1000),
    });

    await expect(f.run()).rejects.toThrow();

    expect(recover).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: uuid(99) },
    { status: 'ACTIVE' },
    { phase: 'SET_PREPARATION' },
    { canAdvance: true },
    { biddingEndsAt: new Date(NOW).toISOString() },
    { preparationEndsAt: new Date(NOW).toISOString() },
    { roundId: 'invalid' },
    { attemptId: 'invalid' },
    { auctionPlayerId: 'invalid' },
    { emergencyPausedAt: 'invalid' },
    { emergencyPausedAt: new Date(NOW + 1).toISOString() },
    { remainingMs: 0 },
    { remainingMs: 30001 },
    { remainingMs: 1.5 },
  ])('rejects invalid recovery projection %j', async patch => {
    const f = fixture();

    Object.assign(f.projection, patch);

    await expect(f.run()).rejects.toThrow();

    expect(reconcile).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: uuid(99) },
    { roundId: uuid(99) },
    { liveAttemptId: uuid(99) },
    { auctionPlayerId: uuid(99) },
    { expired: true },
    { leadingTeamId: uuid(99) },
    { highestBid: '3100000.00' },
  ])('rejects inconsistent verified live state %j', async patch => {
    const f = fixture();

    Object.assign(f.live, patch);

    await expect(f.run()).rejects.toThrow();
  });

  it('rejects a cross-auction eligibility result', async () => {
    const f = fixture();

    f.verified.auctionId = uuid(99);

    await expect(f.run()).rejects.toThrow();
  });

  it('rejects missing active reauction history', async () => {
    const f = fixture();

    Object.assign(f.verified, { activeState: null });

    await expect(f.run()).rejects.toThrow();
  });

  it('rejects inconsistent winning bid identity', async () => {
    const f = fixture();

    f.live.bids.leadingBidId = uuid(99);

    await expect(f.run()).rejects.toThrow();
  });

  it('rejects inconsistent accepted bid count', async () => {
    const f = fixture();

    f.live.bids.validBidCount += 1;

    await expect(f.run()).rejects.toThrow();
  });

  it('rejects a mismatched historical timer', async () => {
    const f = fixture();

    f.live.queue.biddingEndsAtMs += 1;

    await expect(f.run()).rejects.toThrow();
  });

  it('fails closed when financial reconciliation rejects', async () => {
    const f = fixture();

    reconcile.mockRejectedValue(
      new Error('Historical reconciliation failed'),
    );

    await expect(f.run()).rejects.toThrow(
      'Historical reconciliation failed',
    );
  });

  it('rechecks authority after historical reconciliation', async () => {
    const f = fixture();

    reconcile.mockImplementation(async () => {
      vi.setSystemTime(NOW + 3600001);

      return f.verified as unknown as Verified;
    });

    await expect(f.run()).rejects.toThrow();
  });

  it('does not reconcile when the recovery reader rejects', async () => {
    const f = fixture();

    recover.mockRejectedValue(new Error('Recovery rejected'));

    await expect(f.run()).rejects.toThrow('Recovery rejected');

    expect(reconcile).not.toHaveBeenCalled();
  });
});
