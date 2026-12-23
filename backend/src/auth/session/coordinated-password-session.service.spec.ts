
import {
  beginLockedOperation,
} from '../operation/auth-operation-fencing.policy.js';

import {
  completeLockedSessionCreation,
} from '../operation/auth-operation-session-transaction.policy.js';

vi.mock(
  '../operation/auth-operation-fencing.policy.js',
  () => ({
    beginLockedOperation: vi.fn(),
  }),
);

vi.mock(
  '../operation/auth-operation-session-transaction.policy.js',
  () => ({
    completeLockedSessionCreation: vi.fn(),
  }),
);

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  createHash,
} from 'node:crypto';

import type {
  PrismaService,
} from '../../prisma.service.js';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import {
  isSupportedPasswordHash,
} from '../password/password-hash.policy.js';

import type {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  SessionCreationService,
} from './session-creation.service.js';

import {
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

const USER_ID =
  'abcdef12-1234-4123-8123-123456789abc';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$'
  + Buffer.alloc(16, 1).toString('base64').replace(/=+$/, '')
  + '$'
  + Buffer.alloc(32, 2).toString('base64').replace(/=+$/, '');

const CHANGED_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$'
  + Buffer.alloc(16, 3).toString('base64').replace(/=+$/, '')
  + '$'
  + Buffer.alloc(32, 4).toString('base64').replace(/=+$/, '');

const TOKEN =
  Buffer.alloc(32, 5).toString('base64url');

const TOKEN_HASH =
  createHash('sha256').update(TOKEN, 'utf8').digest('hex');

const INVALID_CREDENTIALS = {
  status: 401,
  message: 'Invalid authentication credentials.',
};

const UNAVAILABLE = {
  status: 503,
  message: 'Authentication temporarily unavailable. Please try again.',
};

type CreateInput = {
  data: {
    userId: string;
    refreshTokenHash: string;
    createdAt: Date;
    lastUsedAt: Date;
    updatedAt: Date;
    expiresAt: Date;
    revokedAt: null;
  };
};

function createHarness(ttlSeconds = 2592000) {
  const operations: string[] = [];

  const generate = vi.fn(() => {
    operations.push('generate');

    return {
      token: TOKEN,
      tokenHash: TOKEN_HASH,
    };
  });

  const hashPresentedToken = vi.fn((token: string) => {
    operations.push('verify-token-hash');

    return createHash('sha256')
      .update(token, 'utf8')
      .digest('hex');
  });

  const executeRaw = vi.fn(async () => {
    operations.push('configure');
    return 0;
  });

  const queryRaw = vi.fn(async (
    sql: TemplateStringsArray,
    ..._parameters: unknown[]
  ) => {
    const text = Array.from(sql).join('?');

    if (text.includes('FOR UPDATE')) {
      operations.push('user-lock');
      return [{ id: USER_ID }];
    }

    if (text.includes('pg_advisory_xact_lock')) {
      operations.push('hash-lock');
      return [{ acquired: 1 }];
    }

    throw new Error('Unexpected SQL');
  });

  const findUser = vi.fn(async () => {
    operations.push('credential-recheck');

    return {
      id: USER_ID,
      passwordHash: PASSWORD_HASH,
    } as {
      id: string;
      passwordHash: string | null;
    } | null;
  });

  const findCurrent = vi.fn(async () => {
    operations.push('current-hash-check');

    return null as { id: string } | null;
  });

  const findHistorical = vi.fn(async () => {
    operations.push('historical-hash-check');

    return null as { id: string } | null;
  });

  const createSession = vi.fn(async (
    input: CreateInput,
  ) => {
    operations.push('create-session');

    return {
      id: SESSION_ID,
      userId: input.data.userId,
      createdAt: input.data.createdAt,
      expiresAt: input.data.expiresAt,
    };
  });

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
    user: {
      findUnique: findUser,
    },
    authSession: {
      findUnique: findCurrent,
      create: createSession,
      count: vi.fn().mockResolvedValue(0),
    },
    authRefreshTokenHistory: {
      findUnique: findHistorical,
    },
  };

  type TransactionCallback =
    (transaction: typeof tx) => Promise<unknown>;

  const transaction = vi.fn(async (
    callback: TransactionCallback,
    _options: unknown,
  ) => {
    operations.push('begin');

    const result = await callback(tx);

    operations.push('commit');

    return result;
  });

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const refreshTokens = {
    generate,
    hashPresentedToken,
  } as unknown as RefreshTokenService;

  const config = {
    refreshTokenTtlSeconds: ttlSeconds,
  } as AuthConfig;

  const service = new SessionCreationService(
    prisma,
    refreshTokens,
    config,
  );

  return {
    service,
    operations,
    tx,
    generate,
    hashPresentedToken,
    executeRaw,
    queryRaw,
    findUser,
    findCurrent,
    findHistorical,
    countAuthoritative: tx.authSession.count,
    createSession,
    transaction,
  };
}

describe('Coordinated password transaction boundaries', () => {
  const reservationId =
    '18000000-0000-4000-8000-000000000010';

  const fence = {
    contextId:
      '18000000-0000-4000-8000-000000000001',
    operationId:
      '18000000-0000-4000-8000-000000000002',
    kind: 'EMAIL_LOGIN' as const,
    revision: 1n,
    processingDeadlineAt:
      new Date('2026-12-14T12:00:00.000Z'),
  };

  const proof = {
    context: {
      cookieSlot: 'a'.repeat(64),
      credential: 'A'.repeat(43),
      expectedRevision: 1n,
    },
    recoveryCookieSlot: 'b'.repeat(64),
    recoveryCredential: 'B'.repeat(42) + 'A',
    expectedKind: 'EMAIL_LOGIN',
  };

  const begin = vi.mocked(beginLockedOperation);
  const complete = vi.mocked(
    completeLockedSessionCreation,
  );

  function credentials() {
    return {
      userId: USER_ID,
      sessionId: SESSION_ID,
      refreshToken: TOKEN,
      createdAt: '2026-12-14T12:00:00.000Z',
      expiresAt: '2027-01-13T12:00:00.000Z',
      refreshCookieSlot: 'c'.repeat(64),
      refreshGeneration: 0n,
    };
  }

  function prepare() {
    begin.mockReset();
    complete.mockReset();
    begin.mockResolvedValue(fence);

    const h = createHarness();

    const execute = () =>
      h.service.createCoordinatedPasswordSession(
        USER_ID,
        PASSWORD_HASH,
        reservationId,
        proof,
      );

    return { h, execute };
  }

  it('rejects failed operation fencing', async () => {
    const { h, execute } = prepare();

    begin.mockRejectedValueOnce(
      new Error('Synthetic fence failure'),
    );

    await expect(execute()).rejects.toThrow();

    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(h.countAuthoritative).not.toHaveBeenCalled();
    expect(h.findUser).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    'rejects %s existing authoritative sessions',
    async (count) => {
      const { h, execute } = prepare();

      h.countAuthoritative.mockResolvedValueOnce(count);

      await expect(execute()).rejects.toMatchObject({
        status: 409,
      });

      expect(h.countAuthoritative).toHaveBeenCalledWith({
        where: {
          browserContextId: fence.contextId,
          isContextAuthoritative: true,
        },
      });

      expect(h.findUser).not.toHaveBeenCalled();
      expect(h.createSession).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    },
  );

  it('rejects a changed password hash', async () => {
    const { h, execute } = prepare();

    h.findUser.mockResolvedValueOnce({
      id: USER_ID,
      passwordHash: CHANGED_HASH,
    });

    await expect(execute()).rejects.toMatchObject({
      status: 401,
    });

    expect(h.createSession).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('rejects a missing user', async () => {
    const { h, execute } = prepare();

    h.findUser.mockResolvedValueOnce(null);

    await expect(execute()).rejects.toMatchObject({
      status: 401,
    });

    expect(h.createSession).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('propagates orchestration failure without retry',
    async () => {
      const { h, execute } = prepare();

      complete.mockRejectedValueOnce(
        new Error('Synthetic orchestration failure'),
      );

      await expect(execute()).rejects.toThrow();

      expect(h.transaction).toHaveBeenCalledTimes(1);
      expect(complete).toHaveBeenCalledTimes(1);
    },
  );

  it('returns the completed coordinated result',
    async () => {
      const { h, execute } = prepare();
      const session = credentials();

      complete.mockResolvedValueOnce({
        session,
        contextRevision: 2n,
      });

      await expect(execute()).resolves.toEqual({
        ...session,
        contextRevision: 2n,
      });

      expect(h.transaction).toHaveBeenCalledTimes(1);
      expect(begin).toHaveBeenCalledTimes(1);
      expect(complete).toHaveBeenCalledTimes(1);

      expect(
        begin.mock.invocationCallOrder[0],
      ).toBeLessThan(
        h.countAuthoritative.mock.invocationCallOrder[0],
      );

      expect(
        h.findUser.mock.invocationCallOrder[0],
      ).toBeLessThan(
        complete.mock.invocationCallOrder[0],
      );
    },
  );

  it('withholds credentials until transaction completion',
    async () => {
      const { h, execute } = prepare();
      const session = credentials();

      complete.mockResolvedValueOnce({
        session,
        contextRevision: 2n,
      });

      const originalTransaction =
        h.transaction.getMockImplementation();

      if (!originalTransaction) {
        throw new Error('Missing transaction fixture');
      }

      let entered!: () => void;
      let release!: () => void;

      const reachedCommit = new Promise<void>(
        (resolve) => {
          entered = resolve;
        },
      );

      const commitGate = new Promise<void>(
        (resolve) => {
          release = resolve;
        },
      );

      h.transaction.mockImplementationOnce(
        async (...args) => {
          const result = await originalTransaction(
            ...args,
          );

          entered();
          await commitGate;

          return result;
        },
      );

      let resolved = false;

      const pending = execute().then((result) => {
        resolved = true;
        return result;
      });

      try {
        await Promise.race([
          reachedCommit,
          pending.then(() => {
            throw new Error('Premature credential return');
          }),
        ]);

        expect(resolved).toBe(false);
      } finally {
        release();
      }

      await expect(pending).resolves.toEqual({
        ...session,
        contextRevision: 2n,
      });

      expect(resolved).toBe(true);
    },
  );


  it('rejects a failure after successful orchestration',
    async () => {
      const { h, execute } = prepare();

      complete.mockResolvedValueOnce({
        session: credentials(),
        contextRevision: 2n,
      });

      const original =
        h.transaction.getMockImplementation();

      if (!original) {
        throw new Error('Missing transaction fixture');
      }

      let callbackCompleted = false;

      h.transaction.mockImplementationOnce(
        async (...args) => {
          await original(...args);

          callbackCompleted = true;

          throw new Error('Synthetic commit failure');
        },
      );

      const returned = vi.fn();

      await expect(
        execute().then(returned),
      ).rejects.toThrow();

      expect(callbackCompleted).toBe(true);
      expect(returned).not.toHaveBeenCalled();
      expect(complete).toHaveBeenCalledTimes(1);
      expect(h.transaction).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects an unexpected fenced operation purpose',
    async () => {
      const { h, execute } = prepare();

      begin.mockResolvedValueOnce({
        ...fence,
        kind: 'GOOGLE_LOGIN',
      });

      await expect(execute()).rejects.toMatchObject({
        status: 401,
      });

      expect(h.countAuthoritative).not.toHaveBeenCalled();
      expect(h.findUser).not.toHaveBeenCalled();
      expect(h.createSession).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    },
  );

  it('rejects an authoritative-session lookup failure',
    async () => {
      const { h, execute } = prepare();

      h.countAuthoritative.mockRejectedValueOnce(
        new Error('Synthetic lookup failure'),
      );

      await expect(execute()).rejects.toThrow();

      expect(h.transaction).toHaveBeenCalledTimes(1);
      expect(h.findUser).not.toHaveBeenCalled();
      expect(h.createSession).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    },
  );

  it('does not expose credentials after user lookup failure',
    async () => {
      const { h, execute } = prepare();

      h.findUser.mockRejectedValueOnce(
        new Error('Synthetic user lookup failure'),
      );

      const returned = vi.fn();

      await expect(
        execute().then(returned),
      ).rejects.toThrow();

      expect(returned).not.toHaveBeenCalled();
      expect(h.transaction).toHaveBeenCalledTimes(1);
      expect(h.createSession).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    },
  );

});


describe('Coordinated Google transaction boundaries', () => {
  const subject = '123456789012345678901';

  const fence = {
    contextId: '18000000-0000-4000-8000-000000000021',
    operationId: '18000000-0000-4000-8000-000000000022',
    kind: 'GOOGLE_LOGIN' as const,
    revision: 1n,
    processingDeadlineAt: new Date('2026-12-14T12:00:00.000Z'),
  };

  const proof = {
    context: {
      cookieSlot: 'a'.repeat(64),
      credential: 'A'.repeat(43),
      expectedRevision: 1n,
    },
    recoveryCookieSlot: 'b'.repeat(64),
    recoveryCredential: 'B'.repeat(42) + 'A',
    expectedKind: 'GOOGLE_LOGIN',
  };

  const begin = vi.mocked(beginLockedOperation);
  const complete = vi.mocked(completeLockedSessionCreation);

  function credentials() {
    return {
      userId: USER_ID,
      sessionId: SESSION_ID,
      refreshToken: TOKEN,
      createdAt: '2026-12-14T12:00:00.000Z',
      expiresAt: '2027-01-13T12:00:00.000Z',
      refreshCookieSlot: 'c'.repeat(64),
      refreshGeneration: 0n,
    };
  }

  function prepare() {
    begin.mockReset();
    complete.mockReset();
    begin.mockResolvedValue(fence);

    const h = createHarness();

    h.queryRaw.mockImplementation(async (sql) => {
      const text = Array.from(sql).join('?');

      if (text.includes('FROM "AuthGoogleChallenge"')) {
        h.operations.push('consumption-binding-lock');
        return [{ id: SESSION_ID }];
      }

      if (text.includes('FROM "AuthIdentity"')) {
        h.operations.push('identity-lock');
        return [{ id: SESSION_ID, userId: USER_ID }];
      }

      if (text.includes('FOR UPDATE')) {
        h.operations.push('user-lock');
        return [{ id: USER_ID }];
      }

      if (text.includes('pg_advisory_xact_lock')) {
        h.operations.push('hash-lock');
        return [{ acquired: 1 }];
      }

      throw new Error('Unexpected SQL');
    });

    const execute = () =>
      h.service.createCoordinatedGoogleSession(
        USER_ID,
        subject,
        proof,
      );

    return { h, execute };
  }

  it('rejects invalid user identity before transaction', async () => {
    const { h } = prepare();

    await expect(
      h.service.createCoordinatedGoogleSession(
        'invalid', subject, proof,
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('rejects invalid Google subject before transaction', async () => {
    const { h } = prepare();

    await expect(
      h.service.createCoordinatedGoogleSession(
        USER_ID, '', proof,
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('rejects incorrect operation purpose before transaction', async () => {
    const { h } = prepare();

    await expect(
      h.service.createCoordinatedGoogleSession(
        USER_ID,
        subject,
        { ...proof, expectedKind: 'EMAIL_LOGIN' },
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('rejects fencing failure without session creation', async () => {
    const { h, execute } = prepare();

    begin.mockRejectedValueOnce(new Error('Synthetic failure'));

    await expect(execute()).rejects.toMatchObject({ status: 503 });

    expect(complete).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('rejects an unexpected fenced operation purpose', async () => {
    const { h, execute } = prepare();

    begin.mockResolvedValueOnce({
      ...fence,
      kind: 'EMAIL_LOGIN',
    });

    await expect(execute()).rejects.toMatchObject({ status: 401 });

    expect(h.countAuthoritative).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('rejects missing durable consumption binding', async () => {
    const { h, execute } = prepare();

    h.queryRaw.mockResolvedValueOnce([]);

    await expect(execute()).rejects.toMatchObject({
      status: 401,
    });

    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    expect(h.countAuthoritative).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects ambiguous durable consumption binding', async () => {
    const { h, execute } = prepare();

    h.queryRaw.mockResolvedValueOnce([
      { id: SESSION_ID },
      { id: USER_ID },
    ]);

    await expect(execute()).rejects.toMatchObject({
      status: 503,
    });

    expect(h.countAuthoritative).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('fails closed when consumption binding lookup fails', async () => {
    const { h, execute } = prepare();

    h.queryRaw.mockRejectedValueOnce(
      new Error('Synthetic consumption lookup failure'),
    );

    await expect(execute()).rejects.toMatchObject({
      status: 503,
    });

    expect(h.countAuthoritative).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects an existing authoritative session', async () => {
    const { h, execute } = prepare();

    h.countAuthoritative.mockResolvedValueOnce(1);

    await expect(execute()).rejects.toMatchObject({ status: 409 });

    expect(complete).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('rejects a missing user', async () => {
    const { h, execute } = prepare();

    h.queryRaw
      .mockResolvedValueOnce([{ id: SESSION_ID }])
      .mockResolvedValueOnce([]);

    await expect(execute()).rejects.toMatchObject({ status: 401 });

    expect(complete).not.toHaveBeenCalled();
  });

  it('rejects a missing Google identity', async () => {
    const { h, execute } = prepare();

    h.queryRaw
      .mockResolvedValueOnce([{ id: SESSION_ID }])
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockResolvedValueOnce([]);

    await expect(execute()).rejects.toMatchObject({ status: 401 });

    expect(complete).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('rejects a mismatched Google identity owner', async () => {
    const { h, execute } = prepare();

    const mismatchedIdentity = {
      id: SESSION_ID,
      userId: SESSION_ID,
    };

    h.queryRaw
      .mockResolvedValueOnce([{ id: SESSION_ID }])
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockResolvedValueOnce([mismatchedIdentity]);

    await expect(execute()).rejects.toMatchObject({ status: 503 });

    expect(complete).not.toHaveBeenCalled();
  });

  it('rejects a refresh hash collision', async () => {
    const { h, execute } = prepare();

    h.findCurrent.mockResolvedValueOnce({ id: SESSION_ID });

    await expect(execute()).rejects.toMatchObject({ status: 503 });

    expect(complete).not.toHaveBeenCalled();
  });

  it('returns the completed coordinated result', async () => {
    const { h, execute } = prepare();

    complete.mockResolvedValueOnce({
      session: credentials(),
      contextRevision: 2n,
    });

    const result = await execute();

    expect(result).toEqual({
      ...credentials(),
      contextRevision: 2n,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(h.operations).toContain(
      'consumption-binding-lock',
    );

    expect(h.operations.indexOf('consumption-binding-lock'))
      .toBeLessThan(h.operations.indexOf('user-lock'));

    expect(h.operations.indexOf('user-lock'))
      .toBeLessThan(h.operations.indexOf('identity-lock'));

    expect(h.operations.indexOf('identity-lock'))
      .toBeLessThan(h.operations.indexOf('hash-lock'));

    expect(complete).toHaveBeenCalledTimes(1);
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it('does not retry failed orchestration', async () => {
    const { h, execute } = prepare();

    complete.mockRejectedValueOnce(new Error('Synthetic failure'));

    await expect(execute()).rejects.toMatchObject({ status: 503 });

    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('rejects commit failure after successful orchestration', async () => {
    const { h, execute } = prepare();

    complete.mockResolvedValueOnce({
      session: credentials(),
      contextRevision: 2n,
    });

    h.transaction.mockImplementationOnce(async (callback) => {
      await callback(h.tx);
      throw new Error('Synthetic commit failure');
    });

    await expect(execute()).rejects.toMatchObject({ status: 503 });

    expect(complete).toHaveBeenCalledTimes(1);
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });
});
