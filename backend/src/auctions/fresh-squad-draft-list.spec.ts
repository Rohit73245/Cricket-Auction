import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  lockAndValidateAuctionActor,
} from './auction-locked-session.js';

import {
  listAuthorizedFreshSquadDrafts,
} from './fresh-squad-draft-list.js';

vi.mock('./auction-locked-session.js', () => ({
  lockAndValidateAuctionActor: vi.fn(),
}));

describe('Authorized Fresh Squad draft discovery', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const sessionId = '22222222-2222-4222-8222-222222222222';

  const authenticated = {
    identity: {
      userId,
      sessionId,
      expiresAt: 0,
    },
  };

  const tx = {
    $queryRaw: vi.fn(),
    auction: {
      findMany: vi.fn(),
    },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaService, '$transaction'>;

  function actor() {
    return {
      userId,
      sessionId,
      emailVerified: true,
      sessionExpiresAt: Date.now() + 60000,
    };
  }

  function row() {
    return {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Test Fresh Squad',
      leagueId: 'IPL',
      season: '2026',
      hostUserId: userId,
      format: 'FRESH_SQUAD',
      mode: 'EXISTING_LEAGUE',
      visibility: 'PRIVATE',
      status: 'DRAFT',
      phase: 'IDLE',
      rulebookId: 'rulebook-1',
      datasetId: 'dataset-1',
      configurationLockedAt: null,
      queueFinalizedAt: null,
    };
  }

  function run() {
    return listAuthorizedFreshSquadDrafts(
      prisma,
      authenticated as unknown as AuthenticatedSession,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();

    authenticated.identity.expiresAt =
      Math.floor(Date.now() / 1000) + 60;

    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue(actor());

    tx.$queryRaw.mockResolvedValue([]);
    tx.auction.findMany.mockResolvedValue([row()]);
  });

  it('returns only the minimal draft projection', async () => {
    expect(await run()).toEqual([{
      id: row().id,
      name: 'Test Fresh Squad',
      leagueId: 'IPL',
      season: '2026',
      status: 'DRAFT',
      stage: 'CONFIGURATION',
    }]);
  });

  it('restricts the query to the authenticated host', async () => {
    await run();

    expect(tx.auction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          hostUserId: userId,
          format: 'FRESH_SQUAD',
          mode: 'EXISTING_LEAGUE',
          visibility: 'PRIVATE',
          status: 'DRAFT',
          phase: 'IDLE',
          rulebookId: { not: null },
          datasetId: { not: null },
        },
      }),
    );
  });

  it('uses serializable transaction isolation', async () => {
    await run();

    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: 'Serializable',
      }),
    );
  });

  it('returns an empty list when no drafts exist', async () => {
    tx.auction.findMany.mockResolvedValue([]);

    expect(await run()).toEqual([]);
  });

  it('identifies initialized drafts', async () => {
    tx.auction.findMany.mockResolvedValue([{
      ...row(),
      configurationLockedAt: new Date(),
    }]);

    expect((await run())[0]?.stage).toBe('INITIALIZED');
  });

  it('identifies finalized drafts', async () => {
    tx.auction.findMany.mockResolvedValue([{
      ...row(),
      configurationLockedAt: new Date(),
      queueFinalizedAt: new Date(),
    }]);

    expect((await run())[0]?.stage).toBe('FINALIZED');
  });

  it('rejects a finalized draft without configuration lock', async () => {
    tx.auction.findMany.mockResolvedValue([{
      ...row(),
      queueFinalizedAt: new Date(),
    }]);

    await expect(run()).rejects.toThrow();
  });

  it.each([
    { hostUserId: 'foreign-host' },
    { format: 'OFFICIAL_RETENTION' },
    { mode: 'CUSTOM' },
    { visibility: 'PUBLIC' },
    { status: 'LIVE' },
    { phase: 'BIDDING' },
    { rulebookId: null },
    { datasetId: null },
    { leagueId: null },
    { season: null },
  ])('rejects incompatible returned draft: %j', async patch => {
    tx.auction.findMany.mockResolvedValue([{
      ...row(),
      ...patch,
    }]);

    await expect(run()).rejects.toThrow();
  });

  it('rejects an unverified actor before querying drafts', async () => {
    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        ...actor(),
        emailVerified: false,
      });

    await expect(run()).rejects.toThrow();

    expect(tx.auction.findMany).not.toHaveBeenCalled();
  });

  it('rejects an expired session before querying drafts', async () => {
    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        ...actor(),
        sessionExpiresAt: Date.now() - 1,
      });

    await expect(run()).rejects.toThrow();

    expect(tx.auction.findMany).not.toHaveBeenCalled();
  });

  it('rejects an expired access token', async () => {
    authenticated.identity.expiresAt =
      Math.floor(Date.now() / 1000) - 1;

    await expect(run()).rejects.toThrow();

    expect(tx.auction.findMany).not.toHaveBeenCalled();
  });

  it('rejects a mismatched authenticated session', async () => {
    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        ...actor(),
        sessionId: 'foreign-session',
      });

    await expect(run()).rejects.toThrow();
  });

  it('rejects authorization failure before reading drafts', async () => {
    vi.mocked(lockAndValidateAuctionActor)
      .mockRejectedValue(new Error('Denied'));

    await expect(run()).rejects.toThrow('Denied');

    expect(tx.auction.findMany).not.toHaveBeenCalled();
  });

  it('rejects access-token expiry during the database read', async () => {
    tx.auction.findMany.mockImplementationOnce(async () => {
      authenticated.identity.expiresAt =
        Math.floor(Date.now() / 1000) - 1;

      return [row()];
    });

    await expect(run()).rejects.toThrow();
  });
});
