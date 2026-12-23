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

describe('SessionRotationService', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns exact immutable credentials after commit', async () => {
    const f = fixture();

    const result = await f.service.rotate(TOKEN);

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

    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('uses the approved transaction configuration', async () => {
    const f = fixture();

    await f.service.rotate(TOKEN);

    expect(f.transaction).toHaveBeenCalledOnce();

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      SESSION_TRANSACTION_OPTIONS,
    );
  });

  it('passes exact identifiers and hash to each helper', async () => {
    const f = fixture();

    const before = Date.now();

    await f.service.rotate(TOKEN);

    const after = Date.now();

    expect(f.hash).toHaveBeenCalledWith(TOKEN);

    expect(mocks.configure)
      .toHaveBeenCalledWith(f.tx);

    expect(mocks.identify)
      .toHaveBeenCalledWith(f.tx, HASH);

    expect(mocks.lockUser)
      .toHaveBeenCalledWith(f.tx, USER_ID);

    expect(mocks.lockSession)
      .toHaveBeenCalledWith(
        f.tx,
        USER_ID,
        SESSION_ID,
      );

    expect(mocks.revalidate)
      .toHaveBeenCalledWith(
        f.tx,
        USER_ID,
        SESSION_ID,
        HASH,
        expect.any(Number),
      );

    const timestamp =
      mocks.revalidate.mock.calls[0][4];

    expect(timestamp).toBeGreaterThanOrEqual(before);
    expect(timestamp).toBeLessThanOrEqual(after);

    expect(mocks.replace)
      .toHaveBeenCalledWith(
        f.tx,
        f.refreshTokens,
        SESSION,
        HASH,
      );
  });

  const malformedTokens: unknown[] = [
    undefined,
    null,
    '',
    123,
    true,
    {},
    [],
    'a'.repeat(42),
    'a'.repeat(44),
    TOKEN + '=',
    TOKEN + '\n',
    ' ' + TOKEN,
    TOKEN.slice(0, -1) + '!',
    TOKEN.slice(0, -1) + 'B',
  ];

  it.each(
    malformedTokens.map((value, index) => ({
      value,
      index,
    })),
  )('rejects malformed token $index before database access', async ({
    value,
  }) => {
    const f = fixture();

    await expectError(
      f.service.rotate(value),
      401,
      INVALID_MESSAGE,
    );

    expect(f.hash).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();

    expectNoMutation();
  });

  const malformedHashes: unknown[] = [
    undefined,
    null,
    '',
    123,
    {},
    'a'.repeat(63),
    'a'.repeat(65),
    'A'.repeat(64),
    'g'.repeat(64),
  ];

  it.each(
    malformedHashes.map((value, index) => ({
      value,
      index,
    })),
  )('rejects malformed hash $index as infrastructure failure', async ({
    value,
  }) => {
    const f = fixture();

    f.hash.mockReturnValueOnce(value as string);

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(f.transaction).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('rejects unknown tokens without locking or mutation', async () => {
    const f = fixture();

    mocks.identify.mockResolvedValueOnce(null);

    await expectError(
      f.service.rotate(TOKEN),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.lockUser).not.toHaveBeenCalled();
    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('rejects a missing user without locking the session', async () => {
    const f = fixture();

    mocks.lockUser.mockResolvedValueOnce(false);

    await expectError(
      f.service.rotate(TOKEN),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.lockSession).not.toHaveBeenCalled();
    expect(mocks.revalidate).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('rejects a missing session without revalidation', async () => {
    const f = fixture();

    mocks.lockSession.mockResolvedValueOnce(false);

    await expectError(
      f.service.rotate(TOKEN),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.revalidate).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('rejects an invalid locked session without mutation', async () => {
    const f = fixture();

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'INVALID',
    });

    await expectError(
      f.service.rotate(TOKEN),
      401,
      INVALID_MESSAGE,
    );

    expectNoMutation();
  });

  it('returns conflict for a concurrent duplicate', async () => {
    const f = fixture();

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'DUPLICATE',
      session: SESSION,
    });

    await expectError(
      f.service.rotate(TOKEN),
      409,
      DUPLICATE_MESSAGE,
    );

    expectNoMutation();

    expect(f.events.at(-1)).toBe('commit');
  });

  it('uses locked revalidation rather than initial token source', async () => {
    const f = fixture();

    mocks.identify.mockResolvedValueOnce({
      userId: USER_ID,
      sessionId: SESSION_ID,
      source: 'CURRENT',
    });

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'DUPLICATE',
      session: SESSION,
    });

    await expectError(
      f.service.rotate(TOKEN),
      409,
      DUPLICATE_MESSAGE,
    );

    expectNoMutation();
  });

  it('rejects a session that expires before rotation mutation', async () => {
    const f = fixture();

    mocks.replace.mockResolvedValueOnce({
      kind: 'INVALID',
    });

    await expectError(
      f.service.rotate(TOKEN),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.replace).toHaveBeenCalledOnce();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it('commits replay revocation before returning unauthorized', async () => {
    const f = fixture();

    mocks.revalidate.mockImplementationOnce(
      async () => {
        f.events.push('revalidate');

        return {
          kind: 'REPLAY',
          session: SESSION,
        };
      },
    );

    await expectError(
      f.service.rotate(TOKEN),
      401,
      INVALID_MESSAGE,
    );

    expect(mocks.revoke)
      .toHaveBeenCalledWith(
        f.tx,
        SESSION,
        HASH,
      );

    expect(mocks.replace).not.toHaveBeenCalled();

    expect(f.events).toEqual([
      'hash',
      'begin',
      'configure',
      'identify',
      'user-lock',
      'session-lock',
      'revalidate',
      'revoke',
      'commit',
    ]);
  });

  it.each([
    {
      outcome: 'INVALID',
      status: 401,
      message: INVALID_MESSAGE,
    },
    {
      outcome: 'DUPLICATE',
      status: 409,
      message: DUPLICATE_MESSAGE,
    },
    {
      outcome: 'REVOKED',
      status: 401,
      message: INVALID_MESSAGE,
    },
  ])('maps replay helper outcome $outcome after commit', async ({
    outcome,
    status,
    message,
  }) => {
    const f = fixture();

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'REPLAY',
      session: SESSION,
    });

    mocks.revoke.mockResolvedValueOnce({
      kind: outcome,
    });

    await expectError(
      f.service.rotate(TOKEN),
      status,
      message,
    );

    expect(mocks.revoke).toHaveBeenCalledOnce();
    expect(mocks.replace).not.toHaveBeenCalled();

    expect(f.events.at(-1)).toBe('commit');
  });

  it('never returns replacement credentials before commit', async () => {
    const f = fixture();

    const entered = deferred();
    const release = deferred();

    f.transaction.mockImplementationOnce(
      async (callback) => {
        const outcome = await callback(f.tx);

        entered.resolve();

        await release.promise;

        f.events.push('commit');

        return outcome;
      },
    );

    let settled = false;

    const operation = f.service.rotate(TOKEN);

    const observed = operation.then((result) => {
      settled = true;
      return result;
    });

    try {
      await entered.promise;

      expect(mocks.replace).toHaveBeenCalledOnce();
      expect(settled).toBe(false);
      expect(f.events).not.toContain('commit');
    } finally {
      release.resolve();
    }

    await expect(observed).resolves.toEqual(
      CREDENTIALS,
    );

    expect(settled).toBe(true);
    expect(f.events.at(-1)).toBe('commit');
  });

  it('does not reject replay until revocation commits', async () => {
    const f = fixture();

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'REPLAY',
      session: SESSION,
    });

    const entered = deferred();
    const release = deferred();

    f.transaction.mockImplementationOnce(
      async (callback) => {
        const outcome = await callback(f.tx);

        entered.resolve();

        await release.promise;

        f.events.push('commit');

        return outcome;
      },
    );

    let settled = false;

    const operation = f.service.rotate(TOKEN);

    const observed = operation.then(
      () => {
        settled = true;
        return null;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );

    try {
      await entered.promise;

      expect(mocks.revoke).toHaveBeenCalledOnce();
      expect(settled).toBe(false);
      expect(f.events).not.toContain('commit');
    } finally {
      release.resolve();
    }

    expect(await observed).toMatchObject({
      status: 401,
      message: INVALID_MESSAGE,
    });

    expect(settled).toBe(true);
    expect(f.events.at(-1)).toBe('commit');
  });

  it('sanitizes cryptographic failures', async () => {
    const f = fixture();

    f.hash.mockImplementationOnce(() => {
      throw new Error(
        'Synthetic sensitive cryptographic failure',
      );
    });

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(f.transaction).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it('sanitizes transaction acquisition failures', async () => {
    const f = fixture();

    f.transaction.mockRejectedValueOnce(
      new Error('Synthetic database acquisition failure'),
    );

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(mocks.configure).not.toHaveBeenCalled();

    expectNoMutation();
  });

  it.each([
    'configure',
    'identify',
    'lockUser',
    'lockSession',
    'revalidate',
    'replace',
    'revoke',
  ] as const)('sanitizes failure from %s', async (stage) => {
    const f = fixture();

    if (stage === 'revoke') {
      mocks.revalidate.mockResolvedValueOnce({
        kind: 'REPLAY',
        session: SESSION,
      });
    }

    mocks[stage].mockRejectedValueOnce(
      new Error(
        'Synthetic sensitive internal failure',
      ),
    );

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(mocks[stage]).toHaveBeenCalledOnce();

    expect(f.events).not.toContain('commit');

    if (stage !== 'replace') {
      expect(mocks.replace).not.toHaveBeenCalled();
    }

    if (stage !== 'revoke') {
      expect(mocks.revoke).not.toHaveBeenCalled();
    }
  });

  it('returns no credentials when rotation commit fails', async () => {
    const f = fixture();

    f.transaction.mockImplementationOnce(
      async (callback) => {
        await callback(f.tx);

        throw new Error(
          'Synthetic rotation commit failure',
        );
      },
    );

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(mocks.replace).toHaveBeenCalledOnce();
    expect(f.events).not.toContain('commit');
  });

  it('returns unavailable when replay revocation commit fails', async () => {
    const f = fixture();

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'REPLAY',
      session: SESSION,
    });

    f.transaction.mockImplementationOnce(
      async (callback) => {
        await callback(f.tx);

        throw new Error(
          'Synthetic revocation commit failure',
        );
      },
    );

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(mocks.revoke).toHaveBeenCalledOnce();
    expect(mocks.replace).not.toHaveBeenCalled();

    expect(f.events).not.toContain('commit');
  });

  it('fails closed on an unexpected revalidation outcome', async () => {
    const f = fixture();

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'UNEXPECTED',
    });

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expectNoMutation();
  });

  it('fails closed on an unexpected replay outcome', async () => {
    const f = fixture();

    mocks.revalidate.mockResolvedValueOnce({
      kind: 'REPLAY',
      session: SESSION,
    });

    mocks.revoke.mockResolvedValueOnce({
      kind: 'UNEXPECTED',
    });

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it('fails closed on an unexpected transaction outcome', async () => {
    const f = fixture();

    f.transaction.mockResolvedValueOnce({
      kind: 'UNEXPECTED',
    });

    await expectError(
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expectNoMutation();
  });



  describe('transactional session refresh rate limiting', () => {
    const RATE_LIMIT_MESSAGE =
      'Too many authentication requests. Please try again later.';

    function blockedResult() {
      return {
        totalHits: 31,
        isBlocked: true,
        timeToExpire: 60,
        timeToBlockExpire: 0,
      };
    }

    it('counts a current token using the trusted session identifier', async () => {
      const f = fixture();

      await expect(f.service.rotate(TOKEN))
        .resolves.toEqual(CREDENTIALS);

      expect(f.increment).toHaveBeenCalledExactlyOnceWith(
        `auth-refresh-session:${SESSION_ID}`,
        60000,
        30,
        0,
        'auth-refresh-session',
      );
    });

    it('checks the allowance after locked revalidation and before mutation', async () => {
      const f = fixture();

      f.increment.mockImplementationOnce(async () => {
        f.events.push('rate-limit');

        return {
          totalHits: 1,
          isBlocked: false,
          timeToExpire: 60,
          timeToBlockExpire: 0,
        };
      });

      await f.service.rotate(TOKEN);

      expect(f.events).toEqual([
        'hash',
        'begin',
        'configure',
        'identify',
        'user-lock',
        'session-lock',
        'revalidate',
        'rate-limit',
        'replace',
        'commit',
      ]);
    });

    it('allows the thirtieth request', async () => {
      const f = fixture();

      f.increment.mockResolvedValueOnce({
        totalHits: 30,
        isBlocked: false,
        timeToExpire: 60,
        timeToBlockExpire: 0,
      });

      await expect(f.service.rotate(TOKEN))
        .resolves.toEqual(CREDENTIALS);

      expect(mocks.replace).toHaveBeenCalledOnce();
    });

    it.each(['CURRENT', 'DUPLICATE'] as const)(
      'rejects an exhausted %s request without mutation',
      async (kind) => {
        const f = fixture();

        mocks.revalidate.mockResolvedValueOnce({
          kind,
          session: SESSION,
        });

        f.increment.mockResolvedValueOnce(blockedResult());

        await expectError(
          f.service.rotate(TOKEN),
          429,
          RATE_LIMIT_MESSAGE,
        );

        expect(f.increment).toHaveBeenCalledOnce();
        expectNoMutation();
        expect(f.events.at(-1)).toBe('commit');
      },
    );

    it('counts duplicate requests while preserving conflict behavior', async () => {
      const f = fixture();

      mocks.revalidate.mockResolvedValueOnce({
        kind: 'DUPLICATE',
        session: SESSION,
      });

      await expectError(
        f.service.rotate(TOKEN),
        409,
        DUPLICATE_MESSAGE,
      );

      expect(f.increment).toHaveBeenCalledOnce();
      expectNoMutation();
    });

    it.each(['CURRENT', 'DUPLICATE'] as const)(
      'fails closed when limiter storage fails for %s',
      async (kind) => {
        const f = fixture();

        mocks.revalidate.mockResolvedValueOnce({
          kind,
          session: SESSION,
        });

        f.increment.mockRejectedValueOnce(
          new Error('Synthetic confidential storage failure'),
        );

        await expectError(
          f.service.rotate(TOKEN),
          503,
          UNAVAILABLE_MESSAGE,
        );

        expectNoMutation();
        expect(f.events).not.toContain('commit');
      },
    );

    it('revokes known replay even when session allowance is exhausted', async () => {
      const f = fixture();

      mocks.revalidate.mockResolvedValueOnce({
        kind: 'REPLAY',
        session: SESSION,
      });

      f.increment.mockResolvedValueOnce(blockedResult());

      await expectError(
        f.service.rotate(TOKEN),
        401,
        INVALID_MESSAGE,
      );

      expect(f.increment).not.toHaveBeenCalled();
      expect(mocks.revoke).toHaveBeenCalledOnce();
      expect(mocks.replace).not.toHaveBeenCalled();
      expect(f.events.at(-1)).toBe('commit');
    });

    it('revokes known replay independently of storage availability', async () => {
      const f = fixture();

      mocks.revalidate.mockResolvedValueOnce({
        kind: 'REPLAY',
        session: SESSION,
      });

      f.increment.mockRejectedValueOnce(
        new Error('Synthetic storage outage'),
      );

      await expectError(
        f.service.rotate(TOKEN),
        401,
        INVALID_MESSAGE,
      );

      expect(f.increment).not.toHaveBeenCalled();
      expect(mocks.revoke).toHaveBeenCalledOnce();
      expect(f.events.at(-1)).toBe('commit');
    });

    it('does not count unknown tokens', async () => {
      const f = fixture();

      mocks.identify.mockResolvedValueOnce(null);

      await expectError(
        f.service.rotate(TOKEN),
        401,
        INVALID_MESSAGE,
      );

      expect(f.increment).not.toHaveBeenCalled();
      expectNoMutation();
    });

    it('does not count invalid locked sessions', async () => {
      const f = fixture();

      mocks.revalidate.mockResolvedValueOnce({
        kind: 'INVALID',
      });

      await expectError(
        f.service.rotate(TOKEN),
        401,
        INVALID_MESSAGE,
      );

      expect(f.increment).not.toHaveBeenCalled();
      expectNoMutation();
    });

    it('does not count malformed tokens', async () => {
      const f = fixture();

      await expectError(
        f.service.rotate('invalid'),
        401,
        INVALID_MESSAGE,
      );

      expect(f.increment).not.toHaveBeenCalled();
      expect(f.transaction).not.toHaveBeenCalled();
      expectNoMutation();
    });

    it('rejects malformed rate-limited transaction outcomes', async () => {
      const f = fixture();

      f.transaction.mockResolvedValueOnce({
        kind: 'RATE_LIMITED',
        credentials: CREDENTIALS,
      });

      await expectError(
        f.service.rotate(TOKEN),
        503,
        UNAVAILABLE_MESSAGE,
      );

      expectNoMutation();
    });

    it('rejects rate-limited outcomes from the mutation helper', async () => {
      const f = fixture();

      mocks.replace.mockResolvedValueOnce({
        kind: 'RATE_LIMITED',
      });

      await expectError(
        f.service.rotate(TOKEN),
        503,
        UNAVAILABLE_MESSAGE,
      );

      expect(f.events).not.toContain('commit');
    });

    it('returns unavailable if a rate-limited transaction fails to commit', async () => {
      const f = fixture();

      f.increment.mockResolvedValueOnce(blockedResult());

      f.transaction.mockImplementationOnce(async (callback) => {
        await callback(f.tx);
        throw new Error('Synthetic commit failure');
      });

      await expectError(
        f.service.rotate(TOKEN),
        503,
        UNAVAILABLE_MESSAGE,
      );

      expectNoMutation();
    });
  });

  describe('rotation outcome security boundaries', () => {
    const malformedOutcomes: unknown[] = [
      undefined,
      null,
      false,
      123,
      'ROTATED',
      [],
      {},
      { kind: 'UNEXPECTED' },
      { kind: 'ROTATED' },
      { kind: 'ROTATED', credentials: null },
      { kind: 'INVALID', credentials: CREDENTIALS },
      Object.create({ kind: 'INVALID' }),
      {
        get kind() {
          throw new Error('Synthetic sensitive getter');
        },
      },
    ];

    it.each(
      malformedOutcomes.map((value, index) => ({
        value,
        index,
      })),
    )(
      'sanitizes malformed committed outcome $index',
      async ({ value }) => {
        const f = fixture();

        f.transaction.mockResolvedValueOnce(value);

        await expectError(
          f.service.rotate(TOKEN),
          503,
          UNAVAILABLE_MESSAGE,
        );

        expectNoMutation();
      },
    );

    it.each(
      [
        ...malformedOutcomes,
        { kind: 'DUPLICATE' },
        { kind: 'REPLAY_REVOKED' },
      ].map((value, index) => ({ value, index })),
    )(
      'rejects malformed mutation outcome $index before commit',
      async ({ value }) => {
        const f = fixture();

        mocks.replace.mockResolvedValueOnce(value);

        await expectError(
          f.service.rotate(TOKEN),
          503,
          UNAVAILABLE_MESSAGE,
        );

        expect(mocks.replace).toHaveBeenCalledOnce();
        expect(mocks.revoke).not.toHaveBeenCalled();
        expect(f.events).not.toContain('commit');
      },
    );

    const malformedCredentials: unknown[] = [
      undefined,
      null,
      [],
      {},
      {
        ...CREDENTIALS,
        sessionId: 'invalid',
      },
      {
        ...CREDENTIALS,
        userId: 'invalid',
      },
      {
        ...CREDENTIALS,
        refreshToken: TOKEN,
      },
      {
        ...CREDENTIALS,
        refreshToken: 'invalid',
      },
      {
        ...CREDENTIALS,
        createdAt: 'invalid',
      },
      {
        ...CREDENTIALS,
        expiresAt: 'invalid',
      },
      {
        ...CREDENTIALS,
        createdAt: '2027-01-15',
      },
      {
        ...CREDENTIALS,
        expiresAt: CREDENTIALS.createdAt,
      },
      {
        ...CREDENTIALS,
        expiresAt: new Date(
          SESSION.createdAtMs - 1,
        ).toISOString(),
      },
      {
        ...CREDENTIALS,
        refreshTokenHash: HASH,
      },
      {
        ...CREDENTIALS,
        [Symbol('unexpected')]: true,
      },
      Object.create(CREDENTIALS),
      {
        ...CREDENTIALS,
        get refreshToken() {
          throw new Error('Synthetic sensitive token getter');
        },
      },
      Object.defineProperty(
        { ...CREDENTIALS },
        'refreshToken',
        { enumerable: false },
      ),
    ];

    it.each(
      malformedCredentials.map((value, index) => ({
        value,
        index,
      })),
    )(
      'rejects malformed mutation credentials $index',
      async ({ value }) => {
        const f = fixture();

        mocks.replace.mockResolvedValueOnce({
          kind: 'ROTATED',
          credentials: value,
        });

        await expectError(
          f.service.rotate(TOKEN),
          503,
          UNAVAILABLE_MESSAGE,
        );

        expect(f.events).not.toContain('commit');
        expect(mocks.revoke).not.toHaveBeenCalled();
      },
    );

    it.each(
      malformedCredentials.map((value, index) => ({
        value,
        index,
      })),
    )(
      'rejects malformed committed credentials $index',
      async ({ value }) => {
        const f = fixture();

        f.transaction.mockResolvedValueOnce({
          kind: 'ROTATED',
          credentials: value,
        });

        await expectError(
          f.service.rotate(TOKEN),
          503,
          UNAVAILABLE_MESSAGE,
        );

        expectNoMutation();
      },
    );

    it.each([
      {
        field: 'sessionId',
        value: '33333333-3333-4333-8333-333333333333',
      },
      {
        field: 'userId',
        value: '44444444-4444-4444-8444-444444444444',
      },
      {
        field: 'createdAt',
        value: new Date(
          SESSION.createdAtMs + 1,
        ).toISOString(),
      },
      {
        field: 'expiresAt',
        value: new Date(
          SESSION.expiresAtMs + 1,
        ).toISOString(),
      },
      {
        field: 'expiresAt',
        value: new Date(
          SESSION.expiresAtMs - 1,
        ).toISOString(),
      },
    ])(
      'rejects changed locked session $field: $value',
      async ({ field, value }) => {
        const f = fixture();

        mocks.replace.mockResolvedValueOnce({
          kind: 'ROTATED',
          credentials: {
            ...CREDENTIALS,
            [field]: value,
          },
        });

        await expectError(
          f.service.rotate(TOKEN),
          503,
          UNAVAILABLE_MESSAGE,
        );

        expect(f.events).not.toContain('commit');
      },
    );

    it('returns a fresh immutable credential object', async () => {
      const f = fixture();

      const mutable = { ...CREDENTIALS };

      mocks.replace.mockResolvedValueOnce({
        kind: 'ROTATED',
        credentials: mutable,
      });

      const result = await f.service.rotate(TOKEN);

      expect(result).toEqual(CREDENTIALS);
      expect(result).not.toBe(mutable);
      expect(Object.isFrozen(result)).toBe(true);

      expect(Object.keys(result).sort()).toEqual([
        'createdAt',
        'expiresAt',
        'refreshToken',
        'sessionId',
        'userId',
      ]);

      mutable.refreshToken = TOKEN;

      expect(result.refreshToken).toBe(NEW_TOKEN);
    });

    it('obtains revalidation time after both row locks', async () => {
      const f = fixture();

      const initialTime = 1800000001000;
      const afterUserLock = initialTime + 1000;
      const afterSessionLock = initialTime + 2000;

      const clock = vi.spyOn(Date, 'now')
        .mockReturnValue(initialTime);

      try {
        mocks.lockUser.mockImplementationOnce(async () => {
          clock.mockReturnValue(afterUserLock);
          return true;
        });

        mocks.lockSession.mockImplementationOnce(async () => {
          clock.mockReturnValue(afterSessionLock);
          return true;
        });

        await f.service.rotate(TOKEN);

        expect(mocks.revalidate).toHaveBeenCalledWith(
          f.tx,
          USER_ID,
          SESSION_ID,
          HASH,
          afterSessionLock,
        );
      } finally {
        clock.mockRestore();
      }
    });

    it('does not expose sensitive internal failure details', async () => {
      const f = fixture();

      const sensitive = [
        TOKEN,
        NEW_TOKEN,
        HASH,
        USER_ID,
        SESSION_ID,
        'Synthetic private database details',
      ];

      mocks.replace.mockRejectedValueOnce(
        new Error(sensitive.join(' ')),
      );

      const error = await f.service.rotate(TOKEN).then(
        () => {
          throw new Error('Unexpected authentication success');
        },
        (failure: unknown) => failure,
      );

      expect(error).toMatchObject({
        status: 503,
        message: UNAVAILABLE_MESSAGE,
      });

      const serialized = JSON.stringify(error);

      for (const secret of sensitive) {
        expect(serialized).not.toContain(secret);
      }

      expect(f.events).not.toContain('commit');
    });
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
      f.service.rotate(TOKEN),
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
      f.service.rotate(TOKEN),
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
      f.service.rotate(TOKEN),
      503,
      UNAVAILABLE_MESSAGE,
    );

    expectNoMutation();
    expect(f.increment).not.toHaveBeenCalled();
    expect(f.events).not.toContain('commit');
  });
});
