import {
  describe,
  expect,
  it,
  vi,
  beforeEach,
} from 'vitest';

import type {
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  create: vi.fn(),
  hostRead: vi.fn(),
  teamRead: vi.fn(),
  request: vi.fn(),
  withdraw: vi.fn(),
  cancel: vi.fn(),
  finalize: vi.fn(),
  start: vi.fn(),
  bid: vi.fn(),
}));

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: mocks.authorize,
}));

vi.mock('./fresh-squad-reauction-round-prisma.js', () => ({
  createLockedReauctionRound: mocks.create,
  readLockedReauctionHostSelection: mocks.hostRead,
  readLockedReauctionTeamRequests: mocks.teamRead,
  requestLockedReauctionPlayer: mocks.request,
  withdrawLockedReauctionRequest: mocks.withdraw,
  cancelLockedReauctionDraft: mocks.cancel,
  finalizeLockedReauctionRound: mocks.finalize,
  startLockedReauctionRound: mocks.start,
}));

vi.mock('./fresh-squad-reauction-bid-prisma.js', () => ({
  persistLockedFreshSquadReauctionBid: mocks.bid,
}));

import {
  placeAuthorizedReauctionBid,
  createAuthorizedReauctionRound,
  finalizeAuthorizedReauctionRound,
  startAuthorizedReauctionRound,
  readAuthorizedReauctionHostSelection,
  readAuthorizedReauctionTeamRequests,
  requestAuthorizedReauctionPlayer,
  withdrawAuthorizedReauctionRequest,
  cancelAuthorizedReauctionDraft,
} from './fresh-squad-reauction-authorized.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const auctionId = id(1);
const roundId = id(2);
const teamId = id(3);
const userId = id(4);
const sessionId = id(5);
const auctionPlayerId = id(6);
const requestId = id(7);

function fixture(permission: 'CONTROL' | 'BID' = 'CONTROL') {
  const authenticated = {
    identity: {
      userId,
      sessionId,
      expiresAt: Math.floor(Date.now() / 1000) + 300,
    },
  } as AuthenticatedSession;

  const actor = {
    userId,
    sessionId,
    emailVerified: true,
    sessionExpiresAt: Date.now() + 300000,
    auctionId,
    permission,
    teamId: permission === 'BID' ? teamId : null,
  };

  mocks.authorize.mockResolvedValue(actor);

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    auction: {
      findUnique: vi.fn().mockResolvedValue({
        id: auctionId,
        hostUserId: userId,
      }),
    },
    auctionTeam: {
      findUnique: vi.fn().mockResolvedValue({
        id: teamId,
        auctionId,
        ownerUserId: userId,
      }),
    },
  };

  const transaction = vi.fn(
    async (fn: (value: typeof tx) => Promise<unknown>) =>
      fn(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  return {
    authenticated, actor, tx, transaction, prisma,
  };
}

beforeEach(() => {
  vi.resetAllMocks();

  for (const fn of [
    mocks.create,
    mocks.hostRead,
    mocks.teamRead,
    mocks.request,
    mocks.withdraw,
    mocks.cancel,
    mocks.finalize,
  ]) {
    fn.mockResolvedValue({ ok: true });
  }
});

describe('authorized reauction operations', () => {
  it('authorizes host selection with CONTROL', async () => {
    const f = fixture();

    await readAuthorizedReauctionHostSelection(
      f.prisma, f.authenticated, auctionId, roundId,
    );

    expect(mocks.authorize).toHaveBeenCalledWith(
      f.tx,
      f.authenticated,
      { auctionId, permission: 'CONTROL' },
    );

    expect(mocks.hostRead).toHaveBeenCalledWith(
      f.tx, auctionId, roundId,
    );
  });

  it('uses serializable transaction isolation', async () => {
    const f = fixture();

    await readAuthorizedReauctionHostSelection(
      f.prisma, f.authenticated, auctionId, roundId,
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

  it('authorizes private requests with BID ownership', async () => {
    const f = fixture('BID');

    await readAuthorizedReauctionTeamRequests(
      f.prisma, f.authenticated,
      { auctionId, roundId, teamId },
    );

    expect(mocks.authorize).toHaveBeenCalledWith(
      f.tx, f.authenticated,
      { auctionId, teamId, permission: 'BID' },
    );

    expect(mocks.teamRead).toHaveBeenCalledWith(
      f.tx, { auctionId, roundId, teamId },
    );

    expect(mocks.hostRead).not.toHaveBeenCalled();
  });

  it('authorizes request creation for the owner', async () => {
    const f = fixture('BID');
    const input = {
      auctionId, roundId, teamId, auctionPlayerId,
    };

    await requestAuthorizedReauctionPlayer(
      f.prisma, f.authenticated, input,
    );

    expect(mocks.request).toHaveBeenCalledWith(
      f.tx, input,
    );
  });

  it('authorizes withdrawal for the owner', async () => {
    const f = fixture('BID');
    const input = {
      auctionId, roundId, teamId, requestId,
    };

    await withdrawAuthorizedReauctionRequest(
      f.prisma, f.authenticated, input,
    );

    expect(mocks.withdraw).toHaveBeenCalledWith(
      f.tx, input,
    );
  });

  it('authorizes cancellation for the host', async () => {
    const f = fixture();

    await cancelAuthorizedReauctionDraft(
      f.prisma, f.authenticated,
      { auctionId, roundId },
    );

    expect(mocks.cancel).toHaveBeenCalledWith(
      f.tx, { auctionId, roundId },
    );
  });

  it('does not execute operations after authorization denial', async () => {
    const f = fixture();

    mocks.authorize.mockRejectedValue(
      new Error('denied'),
    );

    await expect(
      readAuthorizedReauctionHostSelection(
        f.prisma, f.authenticated, auctionId, roundId,
      ),
    ).rejects.toThrow('denied');

    expect(mocks.hostRead).not.toHaveBeenCalled();
  });

  it('rejects a non-host CONTROL actor', async () => {
    const f = fixture();

    f.tx.auction.findUnique.mockResolvedValue({
      id: auctionId,
      hostUserId: id(99),
    });

    await expect(
      readAuthorizedReauctionHostSelection(
        f.prisma, f.authenticated, auctionId, roundId,
      ),
    ).rejects.toThrow('current host');

    expect(mocks.hostRead).not.toHaveBeenCalled();
  });

  it('rejects a non-owner BID actor', async () => {
    const f = fixture('BID');

    f.tx.auctionTeam.findUnique.mockResolvedValue({
      id: teamId,
      auctionId,
      ownerUserId: id(99),
    });

    await expect(
      readAuthorizedReauctionTeamRequests(
        f.prisma, f.authenticated,
        { auctionId, roundId, teamId },
      ),
    ).rejects.toThrow('current team owner');

    expect(mocks.teamRead).not.toHaveBeenCalled();
  });

  it('rejects cross-auction team ownership', async () => {
    const f = fixture('BID');

    f.tx.auctionTeam.findUnique.mockResolvedValue({
      id: teamId,
      auctionId: id(99),
      ownerUserId: userId,
    });

    await expect(
      readAuthorizedReauctionTeamRequests(
        f.prisma, f.authenticated,
        { auctionId, roundId, teamId },
      ),
    ).rejects.toThrow('current team owner');
  });

  it.each([
    { auctionId: id(99) },
    { permission: 'BID' },
    { teamId: id(99) },
    { userId: id(99) },
    { sessionId: id(99) },
    { emailVerified: false },
    { sessionExpiresAt: 0 },
    { sessionExpiresAt: NaN },
  ])('rejects invalid authority: %j', async patch => {
    const f = fixture();

    mocks.authorize.mockResolvedValue({
      ...f.actor, ...patch,
    });

    await expect(
      readAuthorizedReauctionHostSelection(
        f.prisma, f.authenticated, auctionId, roundId,
      ),
    ).rejects.toThrow('invalid or expired');

    expect(mocks.hostRead).not.toHaveBeenCalled();
  });

  it('rejects authority expiring during an operation', async () => {
    const f = fixture();

    mocks.hostRead.mockImplementation(async () => {
      f.actor.sessionExpiresAt = 0;
      return { ok: true };
    });

    await expect(
      readAuthorizedReauctionHostSelection(
        f.prisma, f.authenticated, auctionId, roundId,
      ),
    ).rejects.toThrow('invalid or expired');
  });

  it('rejects authority expiring during ownership lookup', async () => {
    const f = fixture();

    f.tx.auction.findUnique.mockImplementation(async () => {
      f.actor.sessionExpiresAt = 0;
      return { id: auctionId, hostUserId: userId };
    });

    await expect(
      readAuthorizedReauctionHostSelection(
        f.prisma, f.authenticated, auctionId, roundId,
      ),
    ).rejects.toThrow('invalid or expired');

    expect(mocks.hostRead).not.toHaveBeenCalled();
  });

  it('propagates transactional operation failures', async () => {
    const f = fixture();

    mocks.cancel.mockRejectedValue(
      new Error('transaction conflict'),
    );

    await expect(
      cancelAuthorizedReauctionDraft(
        f.prisma, f.authenticated,
        { auctionId, roundId },
      ),
    ).rejects.toThrow('transaction conflict');
  });

  it('rejects malformed round IDs before transaction entry', () => {
    const f = fixture();

    expect(() =>
      readAuthorizedReauctionHostSelection(
        f.prisma, f.authenticated, auctionId, 'invalid',
      ),
    ).toThrow('Invalid reauction identity');

    expect(f.transaction).not.toHaveBeenCalled();
  });
});


describe('round creation and finalization authorization', () => {
  type FinalizeInput = Parameters<
    typeof finalizeAuthorizedReauctionRound
  >[2];

  // These tests verify the authorization boundary.
  // Queue payload validation belongs to the round adapter.
  function finalizeInput(): FinalizeInput {
    return {
      auctionId,
      roundId,
    } as FinalizeInput;
  }

  it('authorizes round creation with CONTROL', async () => {
    const f = fixture();

    await createAuthorizedReauctionRound(
      f.prisma, f.authenticated, auctionId,
    );

    expect(mocks.authorize).toHaveBeenCalledWith(
      f.tx, f.authenticated,
      { auctionId, permission: 'CONTROL' },
    );

    expect(mocks.create).toHaveBeenCalledWith(
      f.tx, auctionId,
    );
  });

  it('rejects unauthorized round creation', async () => {
    const f = fixture();

    mocks.authorize.mockRejectedValue(
      new Error('denied'),
    );

    await expect(
      createAuthorizedReauctionRound(
        f.prisma, f.authenticated, auctionId,
      ),
    ).rejects.toThrow('denied');

    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('rejects non-host round creation', async () => {
    const f = fixture();

    f.tx.auction.findUnique.mockResolvedValue({
      id: auctionId,
      hostUserId: id(99),
    });

    await expect(
      createAuthorizedReauctionRound(
        f.prisma, f.authenticated, auctionId,
      ),
    ).rejects.toThrow('current host');

    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('rejects authority expiry during creation', async () => {
    const f = fixture();

    mocks.create.mockImplementation(async () => {
      f.actor.sessionExpiresAt = 0;
      return { ok: true };
    });

    await expect(
      createAuthorizedReauctionRound(
        f.prisma, f.authenticated, auctionId,
      ),
    ).rejects.toThrow('invalid or expired');
  });

  it('authorizes queue finalization with CONTROL', async () => {
    const f = fixture();
    const input = finalizeInput();

    await finalizeAuthorizedReauctionRound(
      f.prisma, f.authenticated, input,
    );

    expect(mocks.authorize).toHaveBeenCalledWith(
      f.tx, f.authenticated,
      { auctionId, permission: 'CONTROL' },
    );

    expect(mocks.finalize).toHaveBeenCalledWith(
      f.tx, input,
    );
  });

  it('rejects unauthorized finalization', async () => {
    const f = fixture();

    mocks.authorize.mockRejectedValue(
      new Error('denied'),
    );

    await expect(
      finalizeAuthorizedReauctionRound(
        f.prisma, f.authenticated, finalizeInput(),
      ),
    ).rejects.toThrow('denied');

    expect(mocks.finalize).not.toHaveBeenCalled();
  });

  it('rejects non-host finalization', async () => {
    const f = fixture();

    f.tx.auction.findUnique.mockResolvedValue({
      id: auctionId,
      hostUserId: id(99),
    });

    await expect(
      finalizeAuthorizedReauctionRound(
        f.prisma, f.authenticated, finalizeInput(),
      ),
    ).rejects.toThrow('current host');

    expect(mocks.finalize).not.toHaveBeenCalled();
  });

  it('rejects authority expiry during finalization', async () => {
    const f = fixture();

    mocks.finalize.mockImplementation(async () => {
      f.actor.sessionExpiresAt = 0;
      return { ok: true };
    });

    await expect(
      finalizeAuthorizedReauctionRound(
        f.prisma, f.authenticated, finalizeInput(),
      ),
    ).rejects.toThrow('invalid or expired');
  });

  it('snapshots finalization input before authorization', async () => {
    const f = fixture();
    const input = finalizeInput();

    await finalizeAuthorizedReauctionRound(
      f.prisma, f.authenticated, input,
    );

    expect(mocks.finalize.mock.calls[0][1])
      .not.toBe(input);

    expect(mocks.finalize.mock.calls[0][1])
      .toEqual(input);
  });

  it('propagates finalization conflicts', async () => {
    const f = fixture();

    mocks.finalize.mockRejectedValue(
      new Error('queue conflict'),
    );

    await expect(
      finalizeAuthorizedReauctionRound(
        f.prisma, f.authenticated, finalizeInput(),
      ),
    ).rejects.toThrow('queue conflict');
  });
});


describe('host-authorized reauction activation', () => {
  it('requires CONTROL and executes inside the authorized transaction', async () => {
    const f = fixture();

    mocks.start.mockResolvedValue({ ok: true });

    await startAuthorizedReauctionRound(
      f.prisma, f.authenticated, { auctionId, roundId },
    );

    expect(mocks.authorize).toHaveBeenCalledWith(
      f.tx, f.authenticated, { auctionId, permission: 'CONTROL' },
    );

    expect(mocks.start).toHaveBeenCalledWith(
      f.tx, { auctionId, roundId },
    );
  });

  it('does not activate after authorization rejection', async () => {
    const f = fixture();

    mocks.authorize.mockRejectedValue(new Error('Denied'));

    await expect(startAuthorizedReauctionRound(
      f.prisma, f.authenticated, { auctionId, roundId },
    )).rejects.toThrow('Denied');

    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('rejects a non-host actor', async () => {
    const f = fixture();

    f.tx.auction.findUnique.mockResolvedValue({
      id: auctionId,
      hostUserId: id(999),
    });

    await expect(startAuthorizedReauctionRound(
      f.prisma, f.authenticated, { auctionId, roundId },
    )).rejects.toThrow();

    expect(mocks.start).not.toHaveBeenCalled();
  });
});


describe('authorized live reauction bidding', () => {
  const attemptId = id(8);

  function input() {
    return {
      auctionId,
      roundId,
      attemptId,
      teamId,
      amount: 100,
    };
  }

  function setup() {
    const f = fixture('BID');
    const result = Object.freeze({
      auctionId,
      roundId,
      attemptId,
      leadingTeamId: teamId,
      highestBid: '100.00',
    });

    mocks.bid.mockResolvedValue(result);

    return {
      ...f,
      result,
      submit: () => placeAuthorizedReauctionBid(
        f.prisma,
        f.authenticated,
        input(),
      ),
    };
  }

  it('authorizes a bid using the exact team-owner permission', async () => {
    const f = setup();

    expect(await f.submit()).toBe(f.result);

    expect(mocks.authorize).toHaveBeenCalledWith(
      f.tx,
      f.authenticated,
      { auctionId, teamId, permission: 'BID' },
    );

    expect(mocks.bid).toHaveBeenCalledExactlyOnceWith(
      f.tx,
      input(),
    );

    expect(f.tx.auction.findUnique).not.toHaveBeenCalled();
  });

  it('uses the shared serializable transaction and lock timeout', async () => {
    const f = setup();

    await f.submit();

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );

    expect(f.tx.$executeRaw).toHaveBeenCalledTimes(1);

    expect(
      f.tx.$executeRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      mocks.authorize.mock.invocationCallOrder[0],
    );

    expect(
      mocks.authorize.mock.invocationCallOrder[0],
    ).toBeLessThan(
      mocks.bid.mock.invocationCallOrder[0],
    );
  });

  it('does not persist a bid after authorization denial', async () => {
    const f = setup();

    mocks.authorize.mockRejectedValue(
      new Error('BID denied'),
    );

    await expect(f.submit()).rejects.toThrow('BID denied');

    expect(mocks.bid).not.toHaveBeenCalled();
  });

  it('rejects a non-owner before bid persistence', async () => {
    const f = setup();

    f.tx.auctionTeam.findUnique.mockResolvedValue({
      id: teamId,
      auctionId,
      ownerUserId: id(99),
    });

    await expect(f.submit()).rejects.toThrow(
      'current team owner',
    );

    expect(mocks.bid).not.toHaveBeenCalled();
  });

  it('rejects a team belonging to another auction', async () => {
    const f = setup();

    f.tx.auctionTeam.findUnique.mockResolvedValue({
      id: teamId,
      auctionId: id(99),
      ownerUserId: userId,
    });

    await expect(f.submit()).rejects.toThrow(
      'current team owner',
    );

    expect(mocks.bid).not.toHaveBeenCalled();
  });

  it.each([
    { auctionId: id(99) },
    { teamId: id(99) },
    { permission: 'CONTROL' },
    { userId: id(99) },
    { sessionId: id(99) },
    { emailVerified: false },
    { sessionExpiresAt: 0 },
    { sessionExpiresAt: NaN },
  ])('rejects invalid BID authority: %j', async patch => {
    const f = setup();

    mocks.authorize.mockResolvedValue({
      ...f.actor,
      ...patch,
    });

    await expect(f.submit()).rejects.toThrow(
      'invalid or expired',
    );

    expect(mocks.bid).not.toHaveBeenCalled();
  });

  it('rejects an expired authentication token', async () => {
    const f = setup();

    const expired = {
      ...f.authenticated,
      identity: {
        ...f.authenticated.identity,
        expiresAt: 0,
      },
    };

    await expect(placeAuthorizedReauctionBid(
      f.prisma, expired, input(),
    )).rejects.toThrow('invalid or expired');

    expect(mocks.bid).not.toHaveBeenCalled();
  });

  it('rejects session expiry during ownership lookup', async () => {
    const f = setup();

    f.tx.auctionTeam.findUnique.mockImplementation(async () => {
      f.actor.sessionExpiresAt = 0;

      return {
        id: teamId,
        auctionId,
        ownerUserId: userId,
      };
    });

    await expect(f.submit()).rejects.toThrow(
      'invalid or expired',
    );

    expect(mocks.bid).not.toHaveBeenCalled();
  });

  it('rejects session expiry during bid persistence', async () => {
    const f = setup();

    mocks.bid.mockImplementation(async () => {
      f.actor.sessionExpiresAt = 0;
      return f.result;
    });

    await expect(f.submit()).rejects.toThrow(
      'invalid or expired',
    );

    expect(mocks.bid).toHaveBeenCalledTimes(1);
  });

  it('propagates persistence failure without reporting success', async () => {
    const f = setup();

    mocks.bid.mockRejectedValue(
      new Error('Bid persistence conflict'),
    );

    await expect(f.submit()).rejects.toThrow(
      'Bid persistence conflict',
    );
  });

  it('snapshots the request before asynchronous authorization', async () => {
    const f = setup();
    const request = input();

    mocks.authorize.mockImplementation(async () => {
      request.amount = 999;
      request.teamId = id(99);
      return f.actor;
    });

    await placeAuthorizedReauctionBid(
      f.prisma,
      f.authenticated,
      request,
    );

    const persisted = mocks.bid.mock.calls[0][1];

    expect(persisted).toEqual(input());
    expect(persisted).not.toBe(request);
    expect(Object.isFrozen(persisted)).toBe(true);
  });

  it.each([
    { auctionId: 'invalid' },
    { roundId: 'invalid' },
    { attemptId: 'invalid' },
    { teamId: 'invalid' },
  ])('rejects malformed identity before transaction: %j', patch => {
    const f = setup();

    expect(() => placeAuthorizedReauctionBid(
      f.prisma,
      f.authenticated,
      { ...input(), ...patch },
    )).toThrow('Invalid reauction identity');

    expect(f.transaction).not.toHaveBeenCalled();
    expect(mocks.bid).not.toHaveBeenCalled();
  });

  it.each([0, NaN])(
    'rejects invalid amount before transaction: %s',
    amount => {
      const f = setup();

      expect(() => placeAuthorizedReauctionBid(
        f.prisma,
        f.authenticated,
        { ...input(), amount },
      )).toThrow('Invalid reauction bid amount');

      expect(f.transaction).not.toHaveBeenCalled();
      expect(mocks.bid).not.toHaveBeenCalled();
    },
  );
});
