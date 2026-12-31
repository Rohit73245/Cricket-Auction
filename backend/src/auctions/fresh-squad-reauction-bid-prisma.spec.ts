import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  validateLockedFreshSquadReauctionBid,
  persistLockedFreshSquadReauctionBid,
} from './fresh-squad-reauction-bid-prisma.js';

const mocks = vi.hoisted(() => ({
  eligibility: vi.fn(),
}));

vi.mock(
  './fresh-squad-reauction-eligibility-prisma.js',
  () => ({
    readLockedFreshSquadReauctionEligibility:
      mocks.eligibility,
  }),
);

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fixture() {
  const now = Date.now();

  const input = {
    auctionId: id(100),
    roundId: id(200),
    attemptId: id(300),
    teamId: id(10),
    amount: 100,
  };

  const team = {
    teamId: id(10),
    completed: false,
    remainingPurse: '1000.00',
    currentSquadSize: 0,
    currentOverseasPlayers: 0,
  };

  const candidate = {
    auctionPlayerId: id(1),
    basePrice: '100.00',
    isOverseas: false,
  };

  const live = {
    liveAttemptId: input.attemptId,
    leadingTeamId: null as string | null,
    highestBid: null as string | null,
  };

  const state = {
    auctionId: input.auctionId,
    activeState: live,
    rules: {
      currency: 'INR',
      teamPurse: 100000n,
      minimumSquadSize: 2,
      maximumSquadSize: 4,
      maximumOverseasPlayers: 1,
      bidMode: 'FIXED_EXACT',
      bidTiers: [
        {
          upTo: 10000n,
          increment: 100n,
        },
      ],
      aboveLastTierIncrement: 200n,
    },
    minimumPlayerPrice: '100.00',
    trustedTeams: [team],
    verifiedCandidates: [candidate],
  };

  const attempt = {
    id: input.attemptId,
    auctionId: input.auctionId,
    roundId: input.roundId,
    auctionPlayerId: candidate.auctionPlayerId,
    status: 'LIVE',
    biddingEndsAt: new Date(now + 10000),
  };

  const db = {
    reauctionAttempt: {
      findFirst: vi.fn().mockResolvedValue(attempt),
      updateMany: vi.fn().mockResolvedValue({
        count: 1,
      }),
    },
    bid: {
      create: vi.fn().mockImplementation(
        async ({ data }) => ({
          ...data,
          id: id(400),
          amount: new Prisma.Decimal(data.amount),
        }),
      ),
    },
    auctionTeam: {
      updateMany: vi.fn(),
    },
  };

  mocks.eligibility.mockResolvedValue(state);

  return {
    input,
    team,
    candidate,
    live,
    state,
    attempt,
    db,
    tx: db as unknown as Prisma.TransactionClient,
  };
}

describe('reauction financial and persistence boundary', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('validates a first bid at the official base price', async () => {
    const f = fixture();

    const result =
      await validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      );

    expect(result.amountMinor).toBe(10000n);

    expect(mocks.eligibility).toHaveBeenCalledWith(
      f.tx,
      f.input.auctionId,
      undefined,
      f.input.roundId,
    );
  });

  it('rejects an incorrect first bid', async () => {
    const f = fixture();

    f.input.amount = 101;

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects a completed team', async () => {
    const f = fixture();

    f.team.completed = true;

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects a team that already leads', async () => {
    const f = fixture();

    f.live.leadingTeamId = f.input.teamId;
    f.live.highestBid = '100.00';

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects insufficient purse', async () => {
    const f = fixture();

    f.team.remainingPurse = '99.00';

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('preserves the minimum squad financial reserve', async () => {
    const f = fixture();

    f.team.remainingPurse = '150.00';

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects a full squad', async () => {
    const f = fixture();

    f.team.currentSquadSize = 4;

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects an exceeded overseas limit', async () => {
    const f = fixture();

    f.team.currentSquadSize = 1;
    f.team.currentOverseasPlayers = 1;
    f.candidate.isOverseas = true;

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects an expired attempt', async () => {
    const f = fixture();

    f.attempt.biddingEndsAt = new Date(
      Date.now() - 1000,
    );

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects a mismatched attempt identity', async () => {
    const f = fixture();

    f.input.attemptId = id(999);

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects a missing verified candidate', async () => {
    const f = fixture();

    f.state.verifiedCandidates = [];

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('persists a valid bid with an exact 15-second reset', async () => {
    const f = fixture();

    const result =
      await persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      );

    expect(result.highestBid).toBe('100.00');
    expect(result.leadingTeamId).toBe(f.input.teamId);

    expect(
      Date.parse(result.biddingEndsAt) -
      Date.parse(result.acceptedAt),
    ).toBe(15000);

    expect(
      f.db.reauctionAttempt.updateMany,
    ).toHaveBeenCalledTimes(1);

    expect(f.db.bid.create).toHaveBeenCalledTimes(1);

    expect(
      f.db.auctionTeam.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('does not persist an invalid financial bid', async () => {
    const f = fixture();

    f.input.amount = 99;

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();

    expect(
      f.db.reauctionAttempt.updateMany,
    ).not.toHaveBeenCalled();

    expect(f.db.bid.create).not.toHaveBeenCalled();
  });

  it('rejects a failed timer compare-and-set', async () => {
    const f = fixture();

    f.db.reauctionAttempt.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();

    expect(f.db.bid.create).not.toHaveBeenCalled();
  });

  it('propagates bid persistence failure', async () => {
    const f = fixture();

    f.db.bid.create.mockRejectedValue(
      new Error('database write rejected'),
    );

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow('database write rejected');
  });

  it('rejects a mismatched persisted bid', async () => {
    const f = fixture();

    f.db.bid.create.mockImplementation(
      async ({ data }) => ({
        ...data,
        id: id(400),
        teamId: id(999),
        amount: new Prisma.Decimal(data.amount),
      }),
    );

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow(
      'persisted bid integrity mismatch',
    );
  });
});

describe('reauction bid increment and integrity regression', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('accepts the exact next bid from another team', async () => {
    const f = fixture();

    f.live.leadingTeamId = id(11);
    f.live.highestBid = '101.00';
    f.input.amount = 103;

    const result =
      await validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      );

    expect(result.amountMinor).toBe(10300n);
  });

  it('rejects an incorrect subsequent increment', async () => {
    const f = fixture();

    f.live.leadingTeamId = id(11);
    f.live.highestBid = '101.00';
    f.input.amount = 104;

    await expect(
      validateLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();
  });

  it('rejects an unknown bidding team', async () => {
    const f = fixture();

    f.input.teamId = id(999);

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();

    expect(f.db.bid.create).not.toHaveBeenCalled();
  });

  it('rejects a foreign auction snapshot', async () => {
    const f = fixture();

    f.state.auctionId = id(999);

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();

    expect(f.db.bid.create).not.toHaveBeenCalled();
  });

  it('rejects a foreign round attempt', async () => {
    const f = fixture();

    f.attempt.roundId = id(999);

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();

    expect(f.db.bid.create).not.toHaveBeenCalled();
  });

  it('rejects a non-finite bid', async () => {
    const f = fixture();

    f.input.amount = Infinity;

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();

    expect(f.db.bid.create).not.toHaveBeenCalled();
  });

  it('rejects an invalid timer compare-and-set count', async () => {
    const f = fixture();

    f.db.reauctionAttempt.updateMany.mockResolvedValue({
      count: 2,
    });

    await expect(
      persistLockedFreshSquadReauctionBid(
        f.tx, f.input,
      ),
    ).rejects.toThrow();

    expect(f.db.bid.create).not.toHaveBeenCalled();
  });

  it('preserves the original player and attempt identities', async () => {
    const f = fixture();

    await persistLockedFreshSquadReauctionBid(
      f.tx, f.input,
    );

    expect(f.db.bid.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        auctionId: f.input.auctionId,
        auctionPlayerId: f.candidate.auctionPlayerId,
        reauctionAttemptId: f.input.attemptId,
        teamId: f.input.teamId,
        amount: '100.00',
        status: 'VALID',
      }),
    });
  });
});


describe('paused reauction bidding execution safeguards', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    'paused auction',
    'inconsistent emergency pause metadata',
    'expired historical deadline while paused',
  ])('blocks bid persistence for %s', async reason => {
    const f = fixture();

    mocks.eligibility.mockRejectedValue(
      new Error(`Eligibility rejected: ${reason}`),
    );

    await expect(
      persistLockedFreshSquadReauctionBid(f.tx, f.input),
    ).rejects.toThrow(`Eligibility rejected: ${reason}`);

    expect(mocks.eligibility).toHaveBeenCalledWith(
      f.tx,
      f.input.auctionId,
      undefined,
      f.input.roundId,
    );

    expect(f.db.reauctionAttempt.findFirst)
      .not.toHaveBeenCalled();

    expect(f.db.reauctionAttempt.updateMany)
      .not.toHaveBeenCalled();

    expect(f.db.bid.create)
      .not.toHaveBeenCalled();

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });
});
