import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

const mocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  load: vi.fn(),
}));

vi.mock(
  './fresh-squad-secure-initialization.js',
  () => ({
    initializeAuthorizedFreshSquadDraft:
      mocks.initialize,
  }),
);

vi.mock(
  './fresh-squad-configuration-prisma.js',
  () => ({
    loadTrustedFreshSquadConfiguration:
      mocks.load,
  }),
);

import {
  initializePersistentFreshSquadDraft,
} from './fresh-squad-persistent-initialization.js';

const AUCTION =
  '11111111-1111-4111-8111-111111111111';

const HOST =
  '22222222-2222-4222-8222-222222222222';

const OTHER =
  '33333333-3333-4333-8333-333333333333';

const config = Object.freeze({
  selectedTeamCodes: Object.freeze(['MI', 'CSK']),
  excludedPlayerIds: Object.freeze([]),
  queueMode: 'ALL_PLAYERS' as const,
});

function fixture() {
  vi.resetAllMocks();

  const authenticated = {
    identity: { userId: HOST },
  } as AuthenticatedSession;

  const prisma = {} as Pick<
    PrismaService,
    '$transaction'
  >;

  const row = {
    id: AUCTION,
    hostUserId: HOST,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'DRAFT',
    phase: 'IDLE',
    configurationLockedAt: null as Date | null,
  };

  const tx = {
    $queryRaw: vi.fn(async () => [
      { id: AUCTION },
    ]),

    auction: {
      findUnique: vi.fn(async () => ({
        ...row,
      })),

      updateMany: vi.fn(async (args: {
        data: {
          configurationLockedAt: Date;
        };
      }) => {
        row.configurationLockedAt =
          args.data.configurationLockedAt;

        return { count: 1 };
      }),
    },
  };

  mocks.load.mockResolvedValue(config);

  mocks.initialize.mockImplementation(
    async (
      _prisma: unknown,
      _authenticated: unknown,
      auctionId: string,
      loader: (
        tx: Prisma.TransactionClient,
        auctionId: string,
      ) => Promise<unknown>,
    ) => loader(
      tx as unknown as Prisma.TransactionClient,
      auctionId,
    ),
  );

  const run = () =>
    initializePersistentFreshSquadDraft(
      prisma,
      authenticated,
      AUCTION,
    );

  return {
    row,
    tx,
    prisma,
    authenticated,
    run,
  };
}

describe('persistent Fresh Squad initialization', () => {
  it('uses the secure initialization entry point', async () => {
    const f = fixture();

    expect(await f.run()).toEqual(config);

    expect(mocks.initialize)
      .toHaveBeenCalledWith(
        f.prisma,
        f.authenticated,
        AUCTION,
        expect.any(Function),
      );

    expect(mocks.load).toHaveBeenCalledWith(
      f.tx,
      AUCTION,
    );
  });

  it('locks configuration after trusted loading', async () => {
    const f = fixture();

    await f.run();

    expect(f.row.configurationLockedAt)
      .toBeInstanceOf(Date);

    expect(f.tx.auction.updateMany)
      .toHaveBeenCalledWith({
        where: {
          id: AUCTION,
          hostUserId: HOST,
          format: 'FRESH_SQUAD',
          mode: 'EXISTING_LEAGUE',
          status: 'DRAFT',
          phase: 'IDLE',
          configurationLockedAt: null,
        },
        data: {
          configurationLockedAt: expect.any(Date),
        },
      });

    expect(
      mocks.load.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.tx.auction.updateMany.mock
        .invocationCallOrder[0],
    );
  });

  it('rejects a missing parent auction lock', async () => {
    const f = fixture();

    f.tx.$queryRaw.mockResolvedValue([]);

    await expect(f.run()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects mismatched auction identity', async () => {
    const f = fixture();

    f.row.id = OTHER;

    await expect(f.run()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects a different host', async () => {
    const f = fixture();

    f.row.hostUserId = OTHER;

    await expect(f.run()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([
    ['format', 'OFFICIAL_RETENTION'],
    ['mode', 'CUSTOM'],
    ['status', 'ACTIVE'],
    ['phase', 'BIDDING'],
  ] as const)(
    'rejects invalid auction %s',
    async (field, value) => {
      const f = fixture();

      Object.assign(f.row, {
        [field]: value,
      });

      await expect(f.run()).rejects.toThrow();

      expect(f.tx.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects an existing configuration lock', async () => {
    const f = fixture();

    f.row.configurationLockedAt = new Date();

    await expect(f.run()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects unconfigured drafts', async () => {
    const f = fixture();

    mocks.load.mockResolvedValue(null);

    await expect(f.run()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid persistent configuration', async () => {
    const f = fixture();

    mocks.load.mockRejectedValue(
      new Error('Invalid configuration'),
    );

    await expect(f.run()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects unsuccessful conditional locking', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(f.run()).rejects.toThrow();
  });

  it('rejects missing persisted lock timestamp', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockResolvedValue({
      count: 1,
    });

    await expect(f.run()).rejects.toThrow();
  });

  it('does not load configuration after authorization rejection', async () => {
    const f = fixture();

    mocks.initialize.mockRejectedValue(
      new Error('Authorization denied'),
    );

    await expect(f.run()).rejects.toThrow();

    expect(mocks.load).not.toHaveBeenCalled();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });
});
