import {
  SessionRefreshRateLimitService,
} from '../rate-limit/session-refresh-rate-limit.service.js';

import {
  describe,
  expect,
  it,
  vi,
  beforeEach,
} from 'vitest';

import {
  createHash,
} from 'node:crypto';

import type {
  PrismaService,
} from '../../prisma.service.js';

import type {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  SessionRotationService,
} from './session-rotation.service.js';

import {
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

const mocks = vi.hoisted(() => ({
  configure: vi.fn(),
  identify: vi.fn(),
  lockUser: vi.fn(),
  lockSession: vi.fn(),
  revalidate: vi.fn(),
  replace: vi.fn(),
  revoke: vi.fn(),
}));

vi.mock(
  './session-transaction.policy.js',
  async (importOriginal) => {
    const actual = await importOriginal<
      typeof import('./session-transaction.policy.js')
    >();

    return {
      ...actual,
      configureSessionTransaction: mocks.configure,
      identifyRefreshToken: mocks.identify,
      lockSessionUser: mocks.lockUser,
      lockAuthSession: mocks.lockSession,
    };
  },
);

vi.mock(
  './session-revalidation.policy.js',
  () => ({
    revalidateLockedSession: mocks.revalidate,
  }),
);

vi.mock(
  './session-rotation-mutation.policy.js',
  () => ({
    replaceLockedRefreshToken: mocks.replace,
  }),
);

vi.mock(
  './session-replay-revocation.policy.js',
  () => ({
    revokeLockedReplaySession: mocks.revoke,
  }),
);

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const TOKEN =
  Buffer.alloc(32, 1).toString('base64url');

const NEW_TOKEN =
  Buffer.alloc(32, 2).toString('base64url');

const HASH = createHash('sha256')
  .update(TOKEN, 'utf8')
  .digest('hex');

const SESSION = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  createdAtMs: 1800000000000,
  expiresAtMs: 1802592000000,
  lastUsedAtMs: 1800000000000,
});

const CREDENTIALS = Object.freeze({
  sessionId: SESSION_ID,
  userId: USER_ID,
  refreshToken: NEW_TOKEN,
  createdAt: new Date(
    SESSION.createdAtMs,
  ).toISOString(),
  expiresAt: new Date(
    SESSION.expiresAtMs,
  ).toISOString(),
});

const INVALID_MESSAGE =
  'Invalid authentication credentials.';

const DUPLICATE_MESSAGE =
  'Refresh request already processed.';

const UNAVAILABLE_MESSAGE =
  'Authentication temporarily unavailable. Please try again.';

function deferred() {
  let resolve!: () => void;

  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

function fixture() {
  const tx = Object.freeze({
    syntheticTransaction: true,
    authSession: {
      findUnique: vi.fn().mockResolvedValue({
        id: SESSION_ID,
        userId: USER_ID,
        browserContextId: null,
        refreshCookieSlot: null,
        refreshGeneration: null,
        isContextAuthoritative: false,
        creationOperationId: null,
      }),
    },
  });

  const events: string[] = [];

  const hash = vi.fn(() => {
    events.push('hash');
    return HASH;
  });

  const refreshTokens = {
    hashPresentedToken: hash,
  } as unknown as RefreshTokenService;

  const transaction = vi.fn(
    async (
      callback: (client: typeof tx) => Promise<unknown>,
      _options: unknown,
    ) => {
      events.push('begin');

      const outcome = await callback(tx);

      events.push('commit');

      return outcome;
    },
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  mocks.configure.mockImplementation(async () => {
    events.push('configure');
  });

  mocks.identify.mockImplementation(async () => {
    events.push('identify');

    return {
      userId: USER_ID,
      sessionId: SESSION_ID,
      source: 'CURRENT',
    };
  });

  mocks.lockUser.mockImplementation(async () => {
    events.push('user-lock');
    return true;
  });

  mocks.lockSession.mockImplementation(async () => {
    events.push('session-lock');
    return true;
  });

  mocks.revalidate.mockImplementation(async () => {
    events.push('revalidate');

    return {
      kind: 'CURRENT',
      session: SESSION,
    };
  });

  mocks.replace.mockImplementation(async () => {
    events.push('replace');

    return {
      kind: 'ROTATED',
      credentials: CREDENTIALS,
    };
  });

  mocks.revoke.mockImplementation(async () => {
    events.push('revoke');

    return {
      kind: 'REVOKED',
    };
  });

  const increment = vi.fn().mockResolvedValue({
    totalHits: 1,
    isBlocked: false,
    timeToExpire: 60,
    timeToBlockExpire: 0,
  });

  const refreshLimiter = new SessionRefreshRateLimitService({
    increment,
  });

  const service = new SessionRotationService(
    prisma,
    refreshTokens,
    refreshLimiter,
  );

  return {
    service,
    transaction,
    hash,
    tx,
    events,
    refreshTokens,
    increment,
  };
}

async function expectError(
  operation: Promise<unknown>,
  status: number,
  message: string,
) {
  await expect(operation).rejects.toMatchObject({
    message,
    status,
  });
}

function expectNoMutation() {
  expect(mocks.replace).not.toHaveBeenCalled();
  expect(mocks.revoke).not.toHaveBeenCalled();
}


const OTHER_USER =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const OTHER_SESSION =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('Session-bound refresh rotation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('rotates only the matching session and returns immutable credentials', async () => {
    const f = fixture();

    const result = await f.service.rotateBound(
      TOKEN, USER_ID, SESSION_ID,
    );

    expect(result).toEqual(CREDENTIALS);
    expect(Object.isFrozen(result)).toBe(true);

    expect(f.events).toEqual([
      'hash',
      'begin',
      'configure',
      'identify',
      'user-lock',
      'session-lock',
      'revalidate',
      'replace',
      'commit',
    ]);

    expect(f.increment).toHaveBeenCalledOnce();
    expect(mocks.replace).toHaveBeenCalledOnce();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it.each([
    [OTHER_USER, SESSION_ID],
    [USER_ID, OTHER_SESSION],
    [OTHER_USER, OTHER_SESSION],
  ])(
    'rejects unrelated expected identity %s / %s',
    async (userId, sessionId) => {
      const f = fixture();

      await expectError(
        f.service.rotateBound(TOKEN, userId, sessionId),
        401,
        INVALID_MESSAGE,
      );

      expect(mocks.lockUser).not.toHaveBeenCalled();
      expect(mocks.lockSession).not.toHaveBeenCalled();
      expect(mocks.revalidate).not.toHaveBeenCalled();
      expect(f.increment).not.toHaveBeenCalled();
      expectNoMutation();
    },
  );

  it.each([
    null,
    undefined,
    '',
    'invalid',
    123,
    {},
    [],
    '11111111-1111-1111-1111-111111111111',
  ])('rejects invalid expected user identity: %j', async (value) => {
    const f = fixture();

    await expectError(
      f.service.rotateBound(TOKEN, value, SESSION_ID),
      401,
      INVALID_MESSAGE,
    );

    expect(f.hash).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.increment).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it.each([
    null,
    undefined,
    '',
    'invalid',
    123,
    {},
    [],
    '22222222-2222-2222-2222-222222222222',
  ])('rejects invalid expected session identity: %j', async (value) => {
    const f = fixture();

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, value),
      401,
      INVALID_MESSAGE,
    );

    expect(f.hash).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.increment).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('normalizes valid uppercase expected UUIDs', async () => {
    const f = fixture();

    const result = await f.service.rotateBound(
      TOKEN,
      USER_ID.toUpperCase(),
      SESSION_ID.toUpperCase(),
    );

    expect(result).toEqual(CREDENTIALS);
  });

  it('rejects an unknown refresh credential', async () => {
    const f = fixture();

    mocks.identify.mockResolvedValueOnce(null);

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.lockUser).not.toHaveBeenCalled();
    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(f.increment).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it.each([
    [OTHER_USER, SESSION_ID],
    [USER_ID, OTHER_SESSION],
    [OTHER_USER, OTHER_SESSION],
  ])(
    'rejects unrelated historical credential %s / %s before locking',
    async (userId, sessionId) => {
      const f = fixture();

      mocks.identify.mockResolvedValueOnce({
        userId,
        sessionId,
        source: 'HISTORICAL',
      });

      await expectError(
        f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
        401,
        INVALID_MESSAGE,
      );

      expect(mocks.lockUser).not.toHaveBeenCalled();
      expect(mocks.lockSession).not.toHaveBeenCalled();
      expect(mocks.revalidate).not.toHaveBeenCalled();
      expect(f.increment).not.toHaveBeenCalled();
      expectNoMutation();
    },
  );

  it.each(['CURRENT', 'DUPLICATE', 'REPLAY'])(
    'rejects a different locked user for %s',
    async (kind) => {
      const f = fixture();

      mocks.revalidate.mockResolvedValueOnce({
        kind,
        session: {
          ...SESSION,
          userId: OTHER_USER,
        },
      });

      await expectError(
        f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
        401,
        INVALID_MESSAGE,
      );

      expect(mocks.lockUser).toHaveBeenCalledOnce();
      expect(mocks.lockSession).toHaveBeenCalledOnce();
      expect(f.increment).not.toHaveBeenCalled();
      expectNoMutation();
    },
  );

  it.each(['CURRENT', 'DUPLICATE', 'REPLAY'])(
    'rejects a different locked session for %s',
    async (kind) => {
      const f = fixture();

      mocks.revalidate.mockResolvedValueOnce({
        kind,
        session: {
          ...SESSION,
          sessionId: OTHER_SESSION,
        },
      });

      await expectError(
        f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
        401,
        INVALID_MESSAGE,
      );

      expect(mocks.lockUser).toHaveBeenCalledOnce();
      expect(mocks.lockSession).toHaveBeenCalledOnce();
      expect(f.increment).not.toHaveBeenCalled();
      expectNoMutation();
    },
  );

  it('preserves the matching historical duplicate policy', async () => {
    const f = fixture();

    mocks.identify.mockResolvedValueOnce({
      userId: USER_ID,
      sessionId: SESSION_ID,
      source: 'HISTORICAL',
    });

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'DUPLICATE',
      session: SESSION,
    });

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      409,
      DUPLICATE_MESSAGE,
    );

    expect(f.increment).toHaveBeenCalledOnce();
    expectNoMutation();
    expect(f.events.at(-1)).toBe('commit');
  });

  it('preserves matching historical replay revocation', async () => {
    const f = fixture();

    mocks.identify.mockResolvedValueOnce({
      userId: USER_ID,
      sessionId: SESSION_ID,
      source: 'HISTORICAL',
    });

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'REPLAY',
      session: SESSION,
    });

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.revoke).toHaveBeenCalledWith(
      f.tx,
      SESSION,
      HASH,
    );

    expect(mocks.replace).not.toHaveBeenCalled();
    expect(f.increment).not.toHaveBeenCalled();
    expect(f.events.at(-1)).toBe('commit');
  });

  it('rejects invalid locked session state', async () => {
    const f = fixture();

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'INVALID',
    });

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      401,
      INVALID_MESSAGE,
    );

    expect(f.increment).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('rejects when the user lock cannot be acquired', async () => {
    const f = fixture();

    mocks.lockUser.mockResolvedValueOnce(false);

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();
    expect(f.increment).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('rejects when the session disappears before locking', async () => {
    const f = fixture();

    mocks.lockSession.mockResolvedValueOnce(false);

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.revalidate).not.toHaveBeenCalled();
    expect(f.increment).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('sanitizes unexpected rotation credentials for another user', async () => {
    const f = fixture();

    mocks.replace.mockResolvedValueOnce({
      kind: 'ROTATED',
      credentials: {
        ...CREDENTIALS,
        userId: OTHER_USER,
      },
    });

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(f.events).not.toContain('commit');
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected rotation credentials for another session', async () => {
    const f = fixture();

    mocks.replace.mockResolvedValueOnce({
      kind: 'ROTATED',
      credentials: {
        ...CREDENTIALS,
        sessionId: OTHER_SESSION,
      },
    });

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(f.events).not.toContain('commit');
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('preserves ordinary unbound restoration', async () => {
    const f = fixture();

    expect(await f.service.rotate(TOKEN))
      .toEqual(CREDENTIALS);

    expect(mocks.replace).toHaveBeenCalledOnce();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});


describe('Legacy coordinated-session isolation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    { browserContextId: SESSION_ID },
    { refreshCookieSlot: 'a'.repeat(64) },
    { refreshGeneration: 0n },
    { isContextAuthoritative: true },
    { creationOperationId: SESSION_ID },
  ])('rejects coordinated metadata %#', async (metadata) => {
    const f = fixture();

    f.tx.authSession.findUnique.mockResolvedValue({
      id: SESSION_ID,
      userId: USER_ID,
      browserContextId: null,
      refreshCookieSlot: null,
      refreshGeneration: null,
      isContextAuthoritative: false,
      creationOperationId: null,
      ...metadata,
    });

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.lockUser).toHaveBeenCalledOnce();
    expect(mocks.lockSession).toHaveBeenCalledOnce();
    expect(mocks.revalidate).not.toHaveBeenCalled();
    expect(f.increment).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('rejects a missing session without mutation', async () => {
    const f = fixture();

    f.tx.authSession.findUnique.mockResolvedValue(null);

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      401,
      INVALID_MESSAGE,
    );

    expectNoMutation();
    expect(f.increment).not.toHaveBeenCalled();
  });

  it('fails closed when isolation storage fails', async () => {
    const f = fixture();

    f.tx.authSession.findUnique.mockRejectedValue(
      new Error('Synthetic isolation failure'),
    );

    await expectError(
      f.service.rotateBound(TOKEN, USER_ID, SESSION_ID),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expectNoMutation();
    expect(f.increment).not.toHaveBeenCalled();
    expect(f.events).not.toContain('commit');
  });
});
