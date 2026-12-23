import {
  describe,
  expect,
  it,
  vi,
  beforeEach,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from '../operation/auth-operation-fencing.policy.js';

import type {
  LockedSessionSnapshot,
} from './session-revalidation.policy.js';

import type {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  RefreshTokenService as RealRefreshTokenService,
} from './refresh-token.service.js';

const mocks = vi.hoisted(() => ({
  boundary: vi.fn(),
  binding: vi.fn(),
  mutation: vi.fn(),
  commit: vi.fn(),
}));

vi.mock(
  '../operation/auth-operation-mutation-boundary.policy.js',
  () => ({
    revalidateMutationBoundary: mocks.boundary,
  }),
);

vi.mock(
  '../operation/auth-refresh-outcome.policy.js',
  () => ({
    commitLockedRefreshOutcome: mocks.commit,
  }),
);

vi.mock(
  './coordinated-refresh-binding.policy.js',
  async (importOriginal) => ({
    ...await importOriginal<
      typeof import('./coordinated-refresh-binding.policy.js')
    >(),
    verifyLockedRefreshBinding: mocks.binding,
  }),
);

vi.mock(
  './coordinated-refresh-mutation.policy.js',
  () => ({
    replaceLockedCoordinatedRefreshToken: mocks.mutation,
  }),
);

import {
  completeLockedRefreshRotation,
} from './coordinated-refresh-transaction.policy.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTEXT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OPERATION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const CREATED = NOW - 60000;
const EXPIRES = CREATED + 2592000000;

const OLD_HASH = 'a'.repeat(64);
const NEW_HASH = 'b'.repeat(64);
const OLD_SLOT = 'c'.repeat(64);
const NEW_SLOT = 'd'.repeat(64);

const TOKEN = new RealRefreshTokenService().generate().token;

const fence: LockedOperationFence = {
  contextId: CONTEXT,
  operationId: OPERATION,
  kind: 'SESSION_REFRESH',
  revision: 4n,
  processingDeadlineAt: new Date(NOW + 10000),
};

const session = {
  userId: USER,
  sessionId: SESSION,
  createdAtMs: CREATED,
  expiresAtMs: EXPIRES,
  lastUsedAtMs: CREATED,
} as LockedSessionSnapshot;

const binding = {
  userId: USER,
  sessionId: SESSION,
  contextId: CONTEXT,
  currentGeneration: 2n,
  presentedGeneration: 2n,
  currentCookieSlot: OLD_SLOT,
  presentedCookieSlot: OLD_SLOT,
  source: 'CURRENT',
};

const rotated = Object.freeze({
  userId: USER,
  sessionId: SESSION,
  refreshToken: TOKEN,
  refreshCookieSlot: NEW_SLOT,
  refreshGeneration: 3n,
  createdAt: new Date(CREATED).toISOString(),
  expiresAt: new Date(EXPIRES).toISOString(),
});

function fixture() {
  const tx = {} as Prisma.TransactionClient;

  const hash = vi.fn().mockReturnValue(NEW_HASH);

  const refreshTokens = {
    hashPresentedToken: hash,
  } as unknown as RefreshTokenService;

  return {
    tx,
    hash,
    refreshTokens,
    execute(
      proof = fence,
      presentedHash: unknown = OLD_HASH,
      presentedSlot: unknown = OLD_SLOT,
    ) {
      return completeLockedRefreshRotation(
        tx,
        refreshTokens,
        proof,
        session,
        presentedHash,
        presentedSlot,
      );
    },
  };
}

beforeEach(() => {
  vi.resetAllMocks();

  mocks.boundary.mockResolvedValue(undefined);
  mocks.binding.mockResolvedValue(binding);
  mocks.mutation.mockResolvedValue(rotated);
  mocks.commit.mockResolvedValue(5n);
});

describe('Coordinated refresh transaction', () => {
  it('returns frozen committed credentials', async () => {
    const result = await fixture().execute();

    expect(result).toEqual({
      session: rotated,
      contextRevision: 5n,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('supports coordinated restoration', async () => {
    await expect(fixture().execute({
      ...fence,
      kind: 'SESSION_RESTORE',
    })).resolves.toMatchObject({
      contextRevision: 5n,
    });
  });

  it('enforces transaction execution order', async () => {
    const f = fixture();

    await f.execute();

    const order = [
      mocks.boundary,
      mocks.binding,
      mocks.mutation,
      f.hash,
      mocks.commit,
    ].map(
      (mock) => mock.mock.invocationCallOrder[0],
    );

    expect(order).toEqual(
      [...order].sort((a, b) => a - b),
    );

    expect(new Set(order).size).toBe(5);
  });

  it('commits exact historical and current evidence',
    async () => {
      const f = fixture();

      await f.execute();

      expect(mocks.commit).toHaveBeenCalledExactlyOnceWith(
        f.tx,
        fence,
        {
          userId: USER,
          sessionId: SESSION,
          previousHash: OLD_HASH,
          previousSlot: OLD_SLOT,
          previousGeneration: 2n,
          currentHash: NEW_HASH,
          currentSlot: NEW_SLOT,
          currentGeneration: 3n,
          createdAtMs: CREATED,
          expiresAtMs: EXPIRES,
        },
      );
    },
  );

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_ENROLLMENT',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ] as const)('rejects unrelated operation %s',
    async (kind) => {
      await expect(fixture().execute({
        ...fence,
        kind,
      })).rejects.toBeDefined();

      expect(mocks.boundary).not.toHaveBeenCalled();
      expect(mocks.mutation).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid revision', async () => {
    await expect(fixture().execute({
      ...fence,
      revision: -1n,
    })).rejects.toBeDefined();

    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('rejects malformed presented hash', async () => {
    await expect(fixture().execute(
      fence, 'invalid',
    )).rejects.toBeDefined();

    expect(mocks.binding).not.toHaveBeenCalled();
  });

  it('rejects malformed cookie slot', async () => {
    await expect(fixture().execute(
      fence, OLD_HASH, 'invalid',
    )).rejects.toBeDefined();

    expect(mocks.binding).not.toHaveBeenCalled();
  });

  it.each([
    { source: 'HISTORICAL' },
    { userId: SESSION },
    { sessionId: USER },
    { contextId: OPERATION },
    { currentGeneration: -1n },
    { currentGeneration: 9223372036854775807n },
  ])('rejects invalid credential binding %#',
    async (patch) => {
      mocks.binding.mockResolvedValueOnce({
        ...binding,
        ...patch,
      });

      await expect(fixture().execute())
        .rejects.toBeDefined();

      expect(mocks.mutation).not.toHaveBeenCalled();
      expect(mocks.commit).not.toHaveBeenCalled();
    },
  );

  it.each([
    { userId: SESSION },
    { sessionId: USER },
    { refreshToken: 'invalid' },
    { refreshCookieSlot: 'invalid' },
    { refreshCookieSlot: OLD_SLOT },
    { refreshGeneration: 2n },
    { refreshGeneration: 4n },
    { createdAt: 'invalid' },
    { expiresAt: 'invalid' },
    {
      createdAt: new Date(CREATED + 1000)
        .toISOString(),
    },
    {
      expiresAt: new Date(EXPIRES + 1000)
        .toISOString(),
    },
    {
      expiresAt: new Date(EXPIRES - 1000)
        .toISOString(),
    },
  ])('rejects inconsistent rotation result %#',
    async (patch) => {
      mocks.mutation.mockResolvedValueOnce({
        ...rotated,
        ...patch,
      });

      await expect(fixture().execute())
        .rejects.toBeDefined();

      expect(mocks.commit).not.toHaveBeenCalled();
    },
  );

  it.each([null, 'invalid', OLD_HASH])(
    'rejects invalid replacement hash %#',
    async (value) => {
      const f = fixture();

      f.hash.mockReturnValueOnce(value);

      await expect(f.execute()).rejects.toBeDefined();

      expect(mocks.commit).not.toHaveBeenCalled();
    },
  );

  it.each([
    'boundary',
    'binding',
    'mutation',
    'commit',
  ] as const)('propagates %s failure',
    async (stage) => {
      const failure = new Error('Synthetic failure');

      mocks[stage].mockRejectedValueOnce(failure);

      await expect(fixture().execute())
        .rejects.toBe(failure);

      if (stage !== 'commit') {
        expect(mocks.commit).not.toHaveBeenCalled();
      }
    },
  );

  it.each([4n, 6n, null])(
    'rejects unexpected committed revision %#',
    async (revision) => {
      mocks.commit.mockResolvedValueOnce(revision);

      await expect(fixture().execute())
        .rejects.toBeDefined();
    },
  );
});
