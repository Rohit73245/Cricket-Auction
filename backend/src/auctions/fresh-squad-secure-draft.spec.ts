import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

const mocks = vi.hoisted(() => ({
  configure: vi.fn(),
  lock: vi.fn(),
  bind: vi.fn(),
}));

vi.mock(
  '../auth/session/session-transaction.policy.js',
  () => ({
    configureSessionTransaction: mocks.configure,
    SESSION_TRANSACTION_OPTIONS: {
      isolationLevel: 'ReadCommitted',
      maxWait: 5000,
      timeout: 10000,
    },
  }),
);

vi.mock('./auction-locked-session.js', () => ({
  lockAndValidateAuctionActor: mocks.lock,
}));

vi.mock('./fresh-squad-draft-binding.js', () => ({
  bindFreshSquadDraft: mocks.bind,
}));

import {
  createAuthorizedFreshSquadDraft,
} from './fresh-squad-secure-draft.js';

const NOW = 1798542000000;

const userId = '10000000-0000-4000-8000-000000000001';
const sessionId = '10000000-0000-4000-8000-000000000002';
const auctionId = '10000000-0000-4000-8000-000000000003';
const rulebookId = '10000000-0000-4000-8000-000000000004';
const datasetId = '10000000-0000-4000-8000-000000000005';

const input = Object.freeze({
  name: 'Secure Fresh Squad',
  leagueId: 'IPL',
  season: '2026',
});

const authenticated = {
  identity: {
    userId,
    sessionId,
    expiresAt: Math.floor(NOW / 1000) + 600,
  },
  session: {
    userId,
    sessionId,
  },
} as AuthenticatedSession;

const actor = Object.freeze({
  userId,
  sessionId,
  emailVerified: true,
  sessionExpiresAt: NOW + 600000,
});

const draft = Object.freeze({
  id: auctionId,
  ...input,
  mode: 'EXISTING_LEAGUE',
  format: 'FRESH_SQUAD',
  status: 'DRAFT',
  phase: 'IDLE',
  visibility: 'PRIVATE',
  rulebookId,
  datasetId,
  leagueRulesId: null,
});

const snapshots = Object.freeze({
  rulebookId,
  datasetId,
  format: 'FRESH_SQUAD',
  leagueId: 'IPL',
  season: '2026',
});

const persisted = Object.freeze({
  ...draft,
  hostUserId: userId,
  queueMode: null,
  excludedPlayerIds: null,
  configurationLockedAt: null,
});

const updateMany = vi.fn();
const findUnique = vi.fn();

const tx = {
  auction: {
    updateMany,
    findUnique,
  },
};

const transaction = vi.fn();

const prisma = {
  $transaction: transaction,
} as unknown as Pick<PrismaService, '$transaction'>;

function run(
  evidence: AuthenticatedSession = authenticated,
) {
  return createAuthorizedFreshSquadDraft(
    prisma,
    evidence,
    input,
  );
}

describe('secure Fresh Squad draft creation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    mocks.configure.mockResolvedValue(undefined);
    mocks.lock.mockResolvedValue(actor);
    mocks.bind.mockResolvedValue({
      auction: draft,
      snapshots,
    });

    updateMany.mockResolvedValue({ count: 1 });
    findUnique.mockResolvedValue(persisted);

    transaction.mockImplementation(
      async callback => callback(tx),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('binds and assigns ownership in one serializable transaction', async () => {
    const result = await run();

    expect(transaction).toHaveBeenCalledTimes(1);

    expect(transaction.mock.calls[0][1]).toEqual({
      isolationLevel: 'Serializable',
      maxWait: 5000,
      timeout: 10000,
    });

    expect(mocks.configure).toHaveBeenCalledWith(tx);
    expect(mocks.lock).toHaveBeenCalledWith(tx, authenticated);
    expect(mocks.bind).toHaveBeenCalledWith(tx, input);

    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: auctionId,
        hostUserId: null,
        mode: 'EXISTING_LEAGUE',
        format: 'FRESH_SQUAD',
        status: 'DRAFT',
        phase: 'IDLE',
        visibility: 'PRIVATE',
        rulebookId,
        datasetId,
        configurationLockedAt: null,
      },
      data: {
        hostUserId: userId,
      },
    });

    expect(result.auction).toEqual(persisted);
    expect(result.snapshots).toBe(snapshots);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.auction)).toBe(true);

    const order = [
      mocks.configure.mock.invocationCallOrder[0],
      mocks.lock.mock.invocationCallOrder[0],
      mocks.bind.mock.invocationCallOrder[0],
      updateMany.mock.invocationCallOrder[0],
      findUnique.mock.invocationCallOrder[0],
    ];

    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('rejects unverified email before draft insertion', async () => {
    mocks.lock.mockResolvedValue({
      ...actor,
      emailVerified: false,
    });

    await expect(run()).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(mocks.bind).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('propagates locked-session denial without writing', async () => {
    mocks.lock.mockRejectedValue(
      new UnauthorizedException(),
    );

    await expect(run()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(mocks.bind).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it.each([
    { userId: auctionId },
    { sessionId: auctionId },
    { sessionExpiresAt: NOW },
    { sessionExpiresAt: Number.NaN },
  ])('rejects inconsistent or expired authority: %j', async change => {
    mocks.lock.mockResolvedValue({
      ...actor,
      ...change,
    });

    await expect(run()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(mocks.bind).not.toHaveBeenCalled();
  });

  it('rejects an expired access token', async () => {
    await expect(run({
      ...authenticated,
      identity: {
        ...authenticated.identity,
        expiresAt: Math.floor(NOW / 1000),
      },
    })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(mocks.bind).not.toHaveBeenCalled();
  });

  it('propagates invalid snapshot rejection', async () => {
    mocks.bind.mockRejectedValue(
      new Error('Invalid latest snapshot'),
    );

    await expect(run()).rejects.toThrow(
      'Invalid latest snapshot',
    );

    expect(updateMany).not.toHaveBeenCalled();
  });

  it('rejects session expiry during snapshot binding', async () => {
    mocks.bind.mockImplementation(async () => {
      vi.mocked(Date.now).mockReturnValue(
        actor.sessionExpiresAt,
      );

      return { auction: draft, snapshots };
    });

    await expect(run()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(updateMany).not.toHaveBeenCalled();
  });

  it.each([0, 2])(
    'rejects unexpected ownership update count: %i',
    async count => {
      updateMany.mockResolvedValue({ count });

      await expect(run()).rejects.toThrow(
        'Fresh Squad host assignment failed',
      );

      expect(findUnique).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    { ...persisted, hostUserId: sessionId },
    { ...persisted, datasetId: sessionId },
    { ...persisted, status: 'ACTIVE' },
    { ...persisted, visibility: 'PUBLIC' },
    { ...persisted, queueMode: 'SET_WISE' },
    { ...persisted, excludedPlayerIds: [] },
    { ...persisted, configurationLockedAt: new Date(NOW) },
  ])('rejects inconsistent persisted draft: %j', async value => {
    findUnique.mockResolvedValue(value);

    await expect(run()).rejects.toThrow(
      'Persisted secure Fresh Squad draft mismatch',
    );
  });

  it('rejects expiry at the final transaction fence', async () => {
    findUnique.mockImplementation(async () => {
      vi.mocked(Date.now).mockReturnValue(
        actor.sessionExpiresAt,
      );

      return persisted;
    });

    await expect(run()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it('propagates transaction configuration failure', async () => {
    mocks.configure.mockRejectedValue(
      new Error('Transaction configuration failed'),
    );

    await expect(run()).rejects.toThrow(
      'Transaction configuration failed',
    );

    expect(mocks.lock).not.toHaveBeenCalled();
    expect(mocks.bind).not.toHaveBeenCalled();
  });
});
