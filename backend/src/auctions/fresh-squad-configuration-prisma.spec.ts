import {
  describe,
  expect,
  it,
  vi,
  afterEach,
} from 'vitest';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  snapshots: vi.fn(),
}));

vi.mock(
  './auction-transactional-authorization.js',
  () => ({
    authorizeAuctionTransaction: mocks.authorize,
  }),
);

vi.mock(
  './fresh-squad-bound-snapshot.js',
  () => ({
    loadBoundFreshSquadSnapshots: mocks.snapshots,
  }),
);

import {
  saveAuthorizedFreshSquadConfiguration,
  loadTrustedFreshSquadConfiguration,
} from './fresh-squad-configuration-prisma.js';

const AUCTION =
  '11111111-1111-4111-8111-111111111111';

const HOST =
  '22222222-2222-4222-8222-222222222222';

const SESSION =
  '33333333-3333-4333-8333-333333333333';

const DATASET =
  '44444444-4444-4444-8444-444444444444';

const RULEBOOK =
  '55555555-5555-4555-8555-555555555555';

const PLAYER =
  '66666666-6666-4666-8666-666666666666';

const OTHER =
  '77777777-7777-4777-8777-777777777777';

const input = {
  selectedTeamCodes: ['MI', 'CSK'],
  excludedPlayerIds: [],
  queueMode: 'ALL_PLAYERS',
};

function fixture() {
  vi.resetAllMocks();

  const now = Date.now();

  const authenticated = {
    identity: {
      userId: HOST,
      sessionId: SESSION,
      expiresAt: Math.floor(now / 1000) + 600,
    },
    session: {
      userId: HOST,
      sessionId: SESSION,
    },
  } as AuthenticatedSession;

  const actor = {
    auctionId: AUCTION,
    userId: HOST,
    sessionId: SESSION,
    emailVerified: true,
    sessionExpiresAt: now + 600000,
    permission: 'CONFIGURE',
    teamId: null,
  };

  const row = {
    id: AUCTION,
    hostUserId: HOST,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'DRAFT',
    phase: 'IDLE',
    selectedTeams: null as unknown,
    excludedPlayerIds: null as unknown,
    queueMode: null as unknown,
    configurationLockedAt: null as Date | null,
  };

  const player = {
    datasetId: DATASET,
    playerId: PLAYER,
    playerName: 'Synthetic Player',
    classification: 'CAPPED',
    isOverseas: false,
    isIndianUncapped: false,
    historicalTeamCode: null,
    officialRetainedTeamCode: null,
    isOfficialAuctionListed: true,
    isEligibleReleasedPlayer: false,
    basePrice: '5000000.00',
    priceSource: 'OFFICIAL',
    officialSerial: 1,
    officialSetNumber: 1,
    officialSetCode: 'TEST',
  };

  const snapshots = {
    dataset: { id: DATASET },
    rulebook: { id: RULEBOOK },
    teams: [
      { teamCode: 'MI' },
      { teamCode: 'CSK' },
    ],
    players: [player],
  };

  const tx = {
    $executeRaw: vi.fn(async () => 0),

    auction: {
      findUnique: vi.fn(async () => ({ ...row })),

      updateMany: vi.fn(async (args: {
        data: {
          selectedTeams: unknown;
          excludedPlayerIds: unknown;
          queueMode: unknown;
        };
      }) => {
        Object.assign(row, args.data);
        return { count: 1 };
      }),
    },

    auctionTeam: {
      count: vi.fn(async () => 0),
    },

    auctionPlayer: {
      count: vi.fn(async () => 0),
    },

    bid: {
      count: vi.fn(async () => 0),
    },

    auctionRetainedPlayer: {
      count: vi.fn(async () => 0),
    },
    auctionPlayerAllocation: {
      count: vi.fn().mockResolvedValue(0),
    },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) =>
      Promise<unknown>) => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  mocks.authorize.mockResolvedValue(actor);
  mocks.snapshots.mockResolvedValue(snapshots);

  const save = (value: unknown = input) =>
    saveAuthorizedFreshSquadConfiguration(
      prisma,
      authenticated,
      AUCTION,
      value,
    );

  const load = () =>
    loadTrustedFreshSquadConfiguration(
      tx as unknown as Prisma.TransactionClient,
      AUCTION,
    );

  return {
    authenticated,
    actor,
    row,
    player,
    snapshots,
    tx,
    transaction,
    save,
    load,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('secure Fresh Squad configuration persistence', () => {
  it('saves and rereads verified host configuration', async () => {
    const f = fixture();

    const result = await f.save();

    expect(result).toMatchObject(input);

    expect(mocks.authorize).toHaveBeenCalledWith(
      f.tx,
      f.authenticated,
      {
        auctionId: AUCTION,
        permission: 'CONFIGURE',
      },
    );

    expect(f.tx.auction.updateMany)
      .toHaveBeenCalledTimes(1);

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: 'Serializable',
      }),
    );

    expect(await f.load()).toEqual(result);
  });

  it('rejects invalid input before opening a transaction', async () => {
    const f = fixture();

    await expect(f.save({
      ...input,
      hostUserId: OTHER,
    })).rejects.toThrow();

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects failed transactional authorization', async () => {
    const f = fixture();

    mocks.authorize.mockRejectedValue(
      new Error('Denied'),
    );

    await expect(f.save()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects mismatched host ownership', async () => {
    const f = fixture();

    f.row.hostUserId = OTHER;

    await expect(f.save()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects permanently locked configuration', async () => {
    const f = fixture();

    f.row.configurationLockedAt = new Date();

    await expect(f.save()).rejects.toThrow();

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

      Object.assign(f.row, { [field]: value });

      await expect(f.save()).rejects.toThrow();

      expect(f.tx.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    'auctionTeam',
    'auctionPlayer',
    'bid',
    'auctionRetainedPlayer',
    'auctionPlayerAllocation',
  ] as const)(
    'rejects existing %s inventory',
    async model => {
      const f = fixture();

      f.tx[model].count.mockResolvedValue(1);

      await expect(f.save()).rejects.toThrow();

      expect(f.tx.auction.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects teams outside the bound dataset', async () => {
    const f = fixture();

    await expect(f.save({
      ...input,
      selectedTeamCodes: ['MI', 'UNKNOWN'],
    })).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects unknown player exclusions', async () => {
    const f = fixture();

    await expect(f.save({
      ...input,
      excludedPlayerIds: [OTHER],
    })).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects excluding the entire player pool', async () => {
    const f = fixture();

    await expect(f.save({
      ...input,
      excludedPlayerIds: [PLAYER],
    })).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid verified base prices', async () => {
    const f = fixture();

    f.player.basePrice = '0.00';

    await expect(f.save()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid price provenance', async () => {
    const f = fixture();

    f.player.priceSource = 'RETAINED_FALLBACK';

    await expect(f.save()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid bound snapshot verification', async () => {
    const f = fixture();

    mocks.snapshots.mockRejectedValue(
      new Error('Digest mismatch'),
    );

    await expect(f.save()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects expired session before mutation', async () => {
    const f = fixture();

    f.actor.sessionExpiresAt = Date.now() - 1;

    await expect(f.save()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects expiry after mutation before transaction completion', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockImplementation(
      async args => {
        Object.assign(f.row, args.data);

        f.actor.sessionExpiresAt = Date.now() - 1;

        return { count: 1 };
      },
    );

    await expect(f.save()).rejects.toThrow();

    expect(f.tx.auction.updateMany)
      .toHaveBeenCalledTimes(1);
  });

  it('rejects unsuccessful conditional update', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(f.save()).rejects.toThrow();
  });

  it('rejects persisted configuration mismatch', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockImplementation(
      async args => {
        Object.assign(f.row, args.data);
        f.row.queueMode = 'SET_WISE';
        return { count: 1 };
      },
    );

    await expect(f.save()).rejects.toThrow();
  });
});

describe('trusted persistent configuration loading', () => {
  it('returns null for an unconfigured draft', async () => {
    const f = fixture();

    expect(await f.load()).toBeNull();

    expect(mocks.snapshots).not.toHaveBeenCalled();
  });

  it('loads configuration exclusively from persisted fields', async () => {
    const f = fixture();

    f.row.selectedTeams = ['MI', 'CSK'];
    f.row.excludedPlayerIds = [];
    f.row.queueMode = 'SET_WISE';

    const result = await f.load();

    expect(result).toMatchObject({
      ...input,
      queueMode: 'SET_WISE',
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('rejects malformed stored configuration', async () => {
    const f = fixture();

    f.row.selectedTeams = ['MI', 'MI'];
    f.row.excludedPlayerIds = [];
    f.row.queueMode = 'ALL_PLAYERS';

    await expect(f.load()).rejects.toThrow();
  });

  it('rejects stored teams outside the verified dataset', async () => {
    const f = fixture();

    f.row.selectedTeams = ['MI', 'UNKNOWN'];
    f.row.excludedPlayerIds = [];
    f.row.queueMode = 'ALL_PLAYERS';

    await expect(f.load()).rejects.toThrow();
  });

  it('rejects stored exclusions outside the eligible pool', async () => {
    const f = fixture();

    f.row.selectedTeams = ['MI', 'CSK'];
    f.row.excludedPlayerIds = [OTHER];
    f.row.queueMode = 'ALL_PLAYERS';

    await expect(f.load()).rejects.toThrow();
  });
});
