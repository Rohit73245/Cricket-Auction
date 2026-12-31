import {
  enterFreshSquadFinalReview,
} from './shared-auction-final-review-prisma.js';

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
  readOfficialFreshSquadDeclarationState,
} from './shared-auction-squad-declaration-state.js';

import {
  declareAuthorizedFreshSquadComplete,
} from './shared-auction-squad-declaration-prisma.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./shared-auction-squad-declaration-state.js', () => ({
  readOfficialFreshSquadDeclarationState: vi.fn(),
}));

vi.mock('./shared-auction-final-review-prisma.js', () => ({
  enterFreshSquadFinalReview: vi.fn(),
}));

const NOW = Date.parse('2026-12-30T09:00:00.000Z');

const auctionId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const sessionId = '33333333-3333-4333-8333-333333333333';
const teamId = '44444444-4444-4444-8444-444444444444';
const otherId = '55555555-5555-4555-8555-555555555555';

function fixture() {
  const identity = {
    userId,
    sessionId,
    expiresAt: Math.floor(NOW / 1000) + 3600,
  };

  const authenticated = {
    identity,
  } as unknown as AuthenticatedSession;

  const actor: AuthorizedAuctionActor = {
    userId,
    sessionId,
    emailVerified: true,
    sessionExpiresAt: NOW + 3600000,
    auctionId,
    permission: 'BID',
    teamId,
  };

  type State = Awaited<
    ReturnType<typeof readOfficialFreshSquadDeclarationState>
  >;

  const state = {
    auctionId,
    teamId,
    ownerUserId: userId,
    phase: 'BIDDING',
    squadSize: 18,
    overseasCount: 5,
    remainingPurse: 500000n,
    minimumSquadSize: 18,
    maximumSquadSize: 25 as number | null,
    mandatoryCompositionSatisfied: true,
    hasOutstandingLeadingBid: false,
    hasOutstandingRtmObligation: false,
  };

  const db = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    auctionTeam: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  const tx = db as unknown as Prisma.TransactionClient;

  const transaction = vi.fn(
    async (
      callback: (
        client: Prisma.TransactionClient,
      ) => Promise<unknown>,
    ) => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  vi.mocked(authorizeAuctionTransaction)
    .mockResolvedValue(actor);

  vi.mocked(readOfficialFreshSquadDeclarationState)
    .mockResolvedValue(state as State);

  vi.mocked(enterFreshSquadFinalReview)
    .mockResolvedValue({
      action: 'CONTINUE',
      allowNewPlayerActivation: true,
    });

  function run() {
    return declareAuthorizedFreshSquadComplete(
      prisma,
      authenticated,
      auctionId,
      teamId,
    );
  }

  return {
    identity,
    authenticated,
    actor,
    state,
    db,
    tx,
    transaction,
    run,
  };
}

type Fixture = ReturnType<typeof fixture>;

describe('Owner-authorized atomic squad declaration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns permanent completion confirmation', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      auctionId,
      teamId,
      squadCompleted: true,
      squadCompletedAt: new Date(NOW).toISOString(),
      squadCompletionSource: 'DECLARE',
      squadSize: 18,
      overseasCount: 5,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses existing owner authorization and serializable transaction', async () => {
    const f = fixture();

    await f.run();

    expect(authorizeAuctionTransaction)
      .toHaveBeenCalledWith(
        f.tx,
        f.authenticated,
        { auctionId, teamId, permission: 'BID' },
      );

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );

    expect(f.db.$executeRaw).toHaveBeenCalledTimes(1);

    expect(readOfficialFreshSquadDeclarationState)
      .toHaveBeenCalledWith(f.tx, auctionId, teamId);
  });

  it('writes only permanent completion metadata using CAS', async () => {
    const f = fixture();

    await f.run();

    expect(f.db.auctionTeam.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          id: teamId,
          auctionId,
          ownerUserId: userId,
          squadCompletedAt: null,
          squadCompletionSource: null,
        },
        data: {
          squadCompletedAt: new Date(NOW),
          squadCompletionSource: 'DECLARE',
        },
      });
  });

  it('authorizes and validates before writing', async () => {
    const f = fixture();

    await f.run();

    const lockOrder =
      f.db.$executeRaw.mock.invocationCallOrder[0];

    const authOrder =
      vi.mocked(authorizeAuctionTransaction)
        .mock.invocationCallOrder[0];

    const readOrder =
      vi.mocked(readOfficialFreshSquadDeclarationState)
        .mock.invocationCallOrder[0];

    const writeOrder =
      f.db.auctionTeam.updateMany
        .mock.invocationCallOrder[0];

    expect(lockOrder).toBeLessThan(authOrder);
    expect(authOrder).toBeLessThan(readOrder);
    expect(readOrder).toBeLessThan(writeOrder);
  });

  it('supports declaration during set preparation', async () => {
    const f = fixture();

    f.state.phase = 'SET_PREPARATION';

    await expect(f.run()).resolves.toMatchObject({
      squadCompleted: true,
    });
  });

  it('supports rules without a maximum squad size', async () => {
    const f = fixture();

    f.state.maximumSquadSize = null;

    await expect(f.run()).resolves.toMatchObject({
      squadCompleted: true,
    });
  });

  it('rejects failed transactional authorization', async () => {
    const f = fixture();

    vi.mocked(authorizeAuctionTransaction)
      .mockRejectedValue(new Error('Access denied'));

    await expect(f.run()).rejects.toThrow('Access denied');

    expect(readOfficialFreshSquadDeclarationState)
      .not.toHaveBeenCalled();

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  const invalidAuthorities: Array<{
    name: string;
    change: (f: Fixture) => void;
  }> = [
    {
      name: 'host CONTROL permission',
      change: f => Object.assign(f.actor, {
        permission: 'CONTROL',
      }),
    },
    {
      name: 'unverified email',
      change: f => Object.assign(f.actor, {
        emailVerified: false,
      }),
    },
    {
      name: 'different auction',
      change: f => Object.assign(f.actor, {
        auctionId: otherId,
      }),
    },
    {
      name: 'different team',
      change: f => Object.assign(f.actor, {
        teamId: otherId,
      }),
    },
    {
      name: 'different user',
      change: f => Object.assign(f.actor, {
        userId: otherId,
      }),
    },
    {
      name: 'different session',
      change: f => Object.assign(f.actor, {
        sessionId: otherId,
      }),
    },
    {
      name: 'expired session',
      change: f => Object.assign(f.actor, {
        sessionExpiresAt: NOW,
      }),
    },
    {
      name: 'invalid session expiry',
      change: f => Object.assign(f.actor, {
        sessionExpiresAt: NaN,
      }),
    },
    {
      name: 'expired access token',
      change: f => {
        f.identity.expiresAt = Math.floor(NOW / 1000);
      },
    },
  ];

  it.each(invalidAuthorities)(
    'rejects $name before reading or writing',
    async ({ change }) => {
      const f = fixture();

      change(f);

      await expect(f.run())
        .rejects.toThrow('authority');

      expect(readOfficialFreshSquadDeclarationState)
        .not.toHaveBeenCalled();

      expect(f.db.auctionTeam.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  const invalidStates: Array<{
    name: string;
    change: (f: Fixture) => void;
  }> = [
    {
      name: 'different persisted auction',
      change: f => {
        f.state.auctionId = otherId;
      },
    },
    {
      name: 'different persisted team',
      change: f => {
        f.state.teamId = otherId;
      },
    },
    {
      name: 'different persisted owner',
      change: f => {
        f.state.ownerUserId = otherId;
      },
    },
    {
      name: 'below minimum squad size',
      change: f => {
        f.state.squadSize = 17;
      },
    },
    {
      name: 'above maximum squad size',
      change: f => {
        f.state.squadSize = 26;
      },
    },
    {
      name: 'invalid mandatory composition',
      change: f => {
        f.state.mandatoryCompositionSatisfied = false;
      },
    },
    {
      name: 'unresolved leading bid',
      change: f => {
        f.state.hasOutstandingLeadingBid = true;
      },
    },
    {
      name: 'unresolved RTM obligation',
      change: f => {
        f.state.hasOutstandingRtmObligation = true;
      },
    },
  ];

  it.each(invalidStates)(
    'rejects $name without completion write',
    async ({ change }) => {
      const f = fixture();

      change(f);

      await expect(f.run()).rejects.toThrow();

      expect(f.db.auctionTeam.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('propagates trusted reader rejection without writing', async () => {
    const f = fixture();

    vi.mocked(readOfficialFreshSquadDeclarationState)
      .mockRejectedValue(new Error('Completed squad'));

    await expect(f.run())
      .rejects.toThrow('Completed squad');

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a conflicting or duplicate completion update', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany
      .mockResolvedValue({ count: 0 });

    await expect(f.run())
      .rejects.toThrow('state changed');
  });

  it('rejects unexpected multiple-row completion', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany
      .mockResolvedValue({ count: 2 });

    await expect(f.run())
      .rejects.toThrow('state changed');
  });

  it('rejects authority expiring during trusted state reading', async () => {
    const f = fixture();

    vi.mocked(readOfficialFreshSquadDeclarationState)
      .mockImplementation(async () => {
        vi.setSystemTime(NOW + 3600000);

        return f.state as Awaited<
          ReturnType<typeof readOfficialFreshSquadDeclarationState>
        >;
      });

    await expect(f.run())
      .rejects.toThrow('authority');

    expect(f.db.auctionTeam.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects authority expiring during completion update', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany
      .mockImplementation(async () => {
        vi.setSystemTime(NOW + 3600000);
        return { count: 1 };
      });

    await expect(f.run())
      .rejects.toThrow('authority');

    expect(f.db.auctionTeam.updateMany)
      .toHaveBeenCalledTimes(1);
  });

  it('propagates database update failure without success response', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany
      .mockRejectedValue(new Error('Database update failed'));

    await expect(f.run())
      .rejects.toThrow('Database update failed');
  });

  it('evaluates lifecycle inside the original transaction', async () => {
    const f = fixture();

    await f.run();

    expect(enterFreshSquadFinalReview)
      .toHaveBeenCalledExactlyOnceWith(
        f.tx,
        auctionId,
        { kind: 'LIVE' },
      );

    expect(f.transaction)
      .toHaveBeenCalledTimes(1);
  });

  it('evaluates lifecycle after permanent completion write', async () => {
    const f = fixture();

    await f.run();

    const writeOrder =
      f.db.auctionTeam.updateMany
        .mock.invocationCallOrder[0];

    const lifecycleOrder =
      vi.mocked(enterFreshSquadFinalReview)
        .mock.invocationCallOrder[0];

    expect(writeOrder).toBeLessThan(lifecycleOrder);
  });

  it.each([
    'CONTINUE',
    'RESOLVE_OUTSTANDING',
    'ENTER_FINAL_REVIEW',
  ] as const)(
    'preserves declaration response for %s',
    async action => {
      const f = fixture();

      type Result = Awaited<
        ReturnType<typeof enterFreshSquadFinalReview>
      >;

      const result: Result =
        action === 'CONTINUE'
          ? {
              action,
              allowNewPlayerActivation: true,
            }
          : action === 'RESOLVE_OUTSTANDING'
            ? {
                action,
                allowNewPlayerActivation: false,
              }
            : {
                action,
                allowNewPlayerActivation: false,
                auctionId,
                phase: 'FINAL_REVIEW',
                finalReviewStartedAt:
                  new Date(NOW).toISOString(),
                finalReviewEndsAt:
                  new Date(NOW + 60_000).toISOString(),
                durationMs: 60_000,
              };

      vi.mocked(enterFreshSquadFinalReview)
        .mockResolvedValue(result);

      await expect(f.run()).resolves.toEqual({
        auctionId,
        teamId,
        squadCompleted: true,
        squadCompletedAt: new Date(NOW).toISOString(),
        squadCompletionSource: 'DECLARE',
        squadSize: 18,
        overseasCount: 5,
      });
    },
  );

  it('propagates lifecycle failure from the transaction callback', async () => {
    const f = fixture();

    vi.mocked(enterFreshSquadFinalReview)
      .mockRejectedValue(
        new Error('Lifecycle verification failed'),
      );

    await expect(f.run())
      .rejects.toThrow('Lifecycle verification failed');

    expect(f.db.auctionTeam.updateMany)
      .toHaveBeenCalledTimes(1);

    expect(f.transaction)
      .toHaveBeenCalledTimes(1);
  });

  it.each([
    'session',
    'access token',
  ] as const)(
    'rejects %s expiry during lifecycle evaluation',
    async expiry => {
      const f = fixture();

      if (expiry === 'session') {
        vi.mocked(authorizeAuctionTransaction)
          .mockResolvedValue({
            ...f.actor,
            sessionExpiresAt: NOW + 1000,
          });
      } else {
        f.identity.expiresAt =
          Math.floor(NOW / 1000) + 1;
      }

      vi.mocked(enterFreshSquadFinalReview)
        .mockImplementation(async () => {
          vi.setSystemTime(NOW + 1000);

          return {
            action: 'CONTINUE',
            allowNewPlayerActivation: true,
          };
        });

      await expect(f.run())
        .rejects.toThrow('authority');

      expect(enterFreshSquadFinalReview)
        .toHaveBeenCalledTimes(1);
    },
  );

  it('does not evaluate lifecycle after authorization failure', async () => {
    const f = fixture();

    vi.mocked(authorizeAuctionTransaction)
      .mockRejectedValue(new Error('Access denied'));

    await expect(f.run()).rejects.toThrow('Access denied');

    expect(enterFreshSquadFinalReview)
      .not.toHaveBeenCalled();
  });

  it('does not evaluate lifecycle after eligibility failure', async () => {
    const f = fixture();

    f.state.hasOutstandingLeadingBid = true;

    await expect(f.run()).rejects.toThrow();

    expect(enterFreshSquadFinalReview)
      .not.toHaveBeenCalled();
  });

  it('does not evaluate lifecycle after completion CAS failure', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany
      .mockResolvedValue({ count: 0 });

    await expect(f.run()).rejects.toThrow('state changed');

    expect(enterFreshSquadFinalReview)
      .not.toHaveBeenCalled();
  });

  it('does not evaluate lifecycle after authority expires during the completion write', async () => {
    const f = fixture();

    f.db.auctionTeam.updateMany
      .mockImplementation(async () => {
        vi.setSystemTime(NOW + 3600000);

        return { count: 1 };
      });

    await expect(f.run()).rejects.toThrow('authority');

    expect(enterFreshSquadFinalReview)
      .not.toHaveBeenCalled();
  });
});
