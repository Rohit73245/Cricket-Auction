import {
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

import {
  lockAndValidateAuctionActor,
} from './auction-locked-session.js';

import {
  FreshSquadHostAuthority,
} from './fresh-squad-host-authority.js';

vi.mock('./auction-locked-session.js', () => ({
  lockAndValidateAuctionActor: vi.fn(),
}));

const HOST = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-000000000003';
const AUCTION = '00000000-0000-4000-8000-000000000004';

const raw = vi.fn();
const auctionRead = vi.fn();
const loadConfig = vi.fn();

const tx = {
  $queryRaw: raw,
  auction: { findUnique: auctionRead },
} as unknown as Prisma.TransactionClient;

function evidence(): AuthenticatedSession {
  return {
    identity: {
      userId: HOST,
      sessionId: SESSION,
      expiresAt: Math.floor(Date.now() / 1000) + 600,
    },
    session: {
      userId: HOST,
      sessionId: SESSION,
    },
  } as AuthenticatedSession;
}

function auction() {
  return {
    id: AUCTION,
    hostUserId: HOST,
    visibility: 'PRIVATE',
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'DRAFT',
    phase: 'IDLE',
  };
}

function config() {
  return {
    selectedTeamCodes: ['TEST', 'TEST2'],
    excludedPlayerIds: [],
    queueMode: 'ALL_PLAYERS',
  };
}

function authority() {
  return new FreshSquadHostAuthority(
    evidence(),
    loadConfig,
  );
}

async function prepared() {
  const instance = authority();
  await instance.lockActorBeforeAuction(tx, HOST);
  return instance;
}

describe('Fresh Squad host authority', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        userId: HOST,
        sessionId: SESSION,
        emailVerified: true,
        sessionExpiresAt: Date.now() + 600000,
      });

    raw.mockResolvedValue([{ id: AUCTION }]);
    auctionRead.mockResolvedValue(auction());
    loadConfig.mockResolvedValue(config());
  });

  it('authorizes verified host with explicit configuration', async () => {
    const instance = await prepared();

    const result =
      await instance.authorizeAndLoadConfiguration(
        tx, AUCTION, HOST,
      );

    expect(result).toEqual(config());
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result?.selectedTeamCodes))
      .toBe(true);

    expect(loadConfig)
      .toHaveBeenCalledExactlyOnceWith(tx, AUCTION);
  });

  it('rejects missing pre-auction authentication', async () => {
    await expect(
      authority().authorizeAndLoadConfiguration(
        tx, AUCTION, HOST,
      ),
    ).rejects.toThrow();

    expect(raw).not.toHaveBeenCalled();
    expect(loadConfig).not.toHaveBeenCalled();
  });

  it('rejects a different transaction', async () => {
    const instance = await prepared();

    const different = {
      ...tx,
    } as Prisma.TransactionClient;

    await expect(
      instance.authorizeAndLoadConfiguration(
        different, AUCTION, HOST,
      ),
    ).rejects.toThrow();

    expect(loadConfig).not.toHaveBeenCalled();
  });

  it('rejects actor identity substitution', async () => {
    await expect(
      authority().lockActorBeforeAuction(tx, OTHER),
    ).rejects.toThrow();
  });

  it('rejects unverified actor', async () => {
    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        userId: HOST,
        sessionId: SESSION,
        emailVerified: false,
        sessionExpiresAt: Date.now() + 600000,
      });

    await expect(
      authority().lockActorBeforeAuction(tx, HOST),
    ).rejects.toThrow();
  });

  it('rejects repeated actor locking', async () => {
    const instance = await prepared();

    await expect(
      instance.lockActorBeforeAuction(tx, HOST),
    ).rejects.toThrow();
  });

  it('rejects repeated authorization', async () => {
    const instance = await prepared();

    await instance.authorizeAndLoadConfiguration(
      tx, AUCTION, HOST,
    );

    await expect(
      instance.authorizeAndLoadConfiguration(
        tx, AUCTION, HOST,
      ),
    ).rejects.toThrow();
  });

  it.each([
    ['wrong host', { hostUserId: OTHER }],
    ['unassigned host', { hostUserId: null }],
    ['wrong format', { format: 'OFFICIAL_RETENTION' }],
    ['wrong mode', { mode: 'CUSTOM' }],
    ['non-draft auction', { status: 'LIVE' }],
    ['non-idle auction', { phase: 'BIDDING' }],
  ])('rejects %s', async (_name, changes) => {
    auctionRead.mockResolvedValue({
      ...auction(),
      ...changes,
    });

    const instance = await prepared();

    await expect(
      instance.authorizeAndLoadConfiguration(
        tx, AUCTION, HOST,
      ),
    ).rejects.toThrow();

    expect(loadConfig).not.toHaveBeenCalled();
  });

  it('rejects missing auction lock', async () => {
    raw.mockResolvedValue([]);

    const instance = await prepared();

    await expect(
      instance.authorizeAndLoadConfiguration(
        tx, AUCTION, HOST,
      ),
    ).rejects.toThrow();

    expect(loadConfig).not.toHaveBeenCalled();
  });

  it('rejects missing configuration', async () => {
    loadConfig.mockResolvedValue(null);

    const instance = await prepared();

    await expect(
      instance.authorizeAndLoadConfiguration(
        tx, AUCTION, HOST,
      ),
    ).rejects.toThrow();
  });

  it('rejects invalid queue mode', async () => {
    loadConfig.mockResolvedValue({
      ...config(),
      queueMode: 'UNKNOWN',
    });

    const instance = await prepared();

    await expect(
      instance.authorizeAndLoadConfiguration(
        tx, AUCTION, HOST,
      ),
    ).rejects.toThrow();
  });

  it('rejects session expiry during configuration loading', async () => {
    vi.useFakeTimers();

    try {
      const now = Date.now();

      vi.mocked(lockAndValidateAuctionActor)
        .mockResolvedValue({
          userId: HOST,
          sessionId: SESSION,
          emailVerified: true,
          sessionExpiresAt: now + 1000,
        });

      loadConfig.mockImplementation(async () => {
        vi.setSystemTime(now + 2000);
        return config();
      });

      const instance = await prepared();

      await expect(
        instance.authorizeAndLoadConfiguration(
          tx, AUCTION, HOST,
        ),
      ).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects authentication failure without reading configuration', async () => {
    vi.mocked(lockAndValidateAuctionActor)
      .mockRejectedValue(new Error('Session denied'));

    const instance = authority();

    await expect(
      instance.lockActorBeforeAuction(tx, HOST),
    ).rejects.toThrow('Session denied');

    expect(raw).not.toHaveBeenCalled();
    expect(loadConfig).not.toHaveBeenCalled();
  });
});

describe('Initialization authorization fences', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(lockAndValidateAuctionActor)
      .mockResolvedValue({
        userId: HOST,
        sessionId: SESSION,
        emailVerified: true,
        sessionExpiresAt: Date.now() + 600000,
      });

    raw.mockResolvedValue([{ id: AUCTION }]);
    auctionRead.mockResolvedValue(auction());
    loadConfig.mockResolvedValue(config());
  });

  async function authorized() {
    const instance = await prepared();

    await instance.authorizeAndLoadConfiguration(
      tx, AUCTION, HOST,
    );

    return instance;
  }

  it('rejects writes before authorization', async () => {
    const instance = await prepared();

    expect(() => instance.assertAuthorizationFresh(
      tx, AUCTION,
    )).toThrow();
  });

  it('permits the authorized transaction and auction', async () => {
    const instance = await authorized();

    expect(() => instance.assertAuthorizationFresh(
      tx, AUCTION,
    )).not.toThrow();
  });

  it('rejects a different transaction', async () => {
    const instance = await authorized();

    expect(() => instance.assertAuthorizationFresh(
      { ...tx } as Prisma.TransactionClient,
      AUCTION,
    )).toThrow();
  });

  it('rejects a different auction', async () => {
    const instance = await authorized();

    expect(() => instance.assertAuthorizationFresh(
      tx, OTHER,
    )).toThrow();
  });

  it('rejects database session expiry', async () => {
    vi.useFakeTimers();

    try {
      const now = Date.now();

      vi.mocked(lockAndValidateAuctionActor)
        .mockResolvedValue({
          userId: HOST,
          sessionId: SESSION,
          emailVerified: true,
          sessionExpiresAt: now + 1000,
        });

      const instance = await authorized();

      vi.setSystemTime(now + 2000);

      expect(() => instance.assertAuthorizationFresh(
        tx, AUCTION,
      )).toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects access token expiry', async () => {
    vi.useFakeTimers();

    try {
      const now = Date.now();

      vi.mocked(lockAndValidateAuctionActor)
        .mockResolvedValue({
          userId: HOST,
          sessionId: SESSION,
          emailVerified: true,
          sessionExpiresAt: now + 1200000,
        });

      const instance = await authorized();

      vi.setSystemTime(now + 601000);

      expect(() => instance.assertAuthorizationFresh(
        tx, AUCTION,
      )).toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});
