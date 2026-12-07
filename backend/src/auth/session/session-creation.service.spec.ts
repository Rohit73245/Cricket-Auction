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
    createSession,
    transaction,
  };
}

describe('Session creation test fixtures', () => {
  it('uses valid synthetic password hash fixtures', () => {
    expect(
      isSupportedPasswordHash(PASSWORD_HASH),
    ).toBe(true);

    expect(
      isSupportedPasswordHash(CHANGED_HASH),
    ).toBe(true);

    expect(CHANGED_HASH).not.toBe(PASSWORD_HASH);
  });
});

describe('Successful session creation', () => {
  it('returns only the expected frozen credentials', async () => {
    const h = createHarness();

    const result =
      await h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      );

    expect(result).toEqual({
      sessionId: SESSION_ID,
      userId: USER_ID,
      refreshToken: TOKEN,
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('tokenHash');
  });

  it('uses the approved transaction options', async () => {
    const h = createHarness();

    await h.service.createForVerifiedPassword(
      USER_ID,
      PASSWORD_HASH,
    );

    expect(h.transaction).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      SESSION_TRANSACTION_OPTIONS,
    );
  });

  it('preserves the complete security operation order', async () => {
    const h = createHarness();

    await h.service.createForVerifiedPassword(
      USER_ID,
      PASSWORD_HASH,
    );

    expect(h.operations).toEqual([
      'generate',
      'verify-token-hash',
      'begin',
      'configure',
      'user-lock',
      'credential-recheck',
      'hash-lock',
      'current-hash-check',
      'historical-hash-check',
      'create-session',
      'commit',
    ]);
  });

  it('normalizes uppercase UUID input', async () => {
    const h = createHarness();

    const result =
      await h.service.createForVerifiedPassword(
        USER_ID.toUpperCase(),
        PASSWORD_HASH,
      );

    expect(result.userId).toBe(USER_ID);

    expect(h.findUser).toHaveBeenCalledWith({
      where: { id: USER_ID },
      select: {
        id: true,
        passwordHash: true,
      },
    });

    expect(h.queryRaw.mock.calls[0][1]).toBe(USER_ID);
  });

  it('stores only the token hash with explicit fields', async () => {
    const h = createHarness();

    await h.service.createForVerifiedPassword(
      USER_ID,
      PASSWORD_HASH,
    );

    expect(h.createSession).toHaveBeenCalledTimes(1);

    const input = h.createSession.mock.calls[0][0];

    expect(input).toEqual({
      data: {
        userId: USER_ID,
        refreshTokenHash: TOKEN_HASH,
        createdAt: expect.any(Date),
        lastUsedAt: expect.any(Date),
        updatedAt: expect.any(Date),
        expiresAt: expect.any(Date),
        revokedAt: null,
      },
      select: {
        id: true,
        userId: true,
        createdAt: true,
        expiresAt: true,
      },
    });

    expect(JSON.stringify(input)).not.toContain(TOKEN);

    expect(JSON.stringify(input)).not.toContain(
      PASSWORD_HASH,
    );

    expect(input.data.lastUsedAt.getTime()).toBe(
      input.data.createdAt.getTime(),
    );

    expect(input.data.updatedAt.getTime()).toBe(
      input.data.createdAt.getTime(),
    );
  });

  it.each([
    3600,
    86400,
    604800,
    2592000,
  ])('uses fixed expiry for TTL %s', async (ttl) => {
    const h = createHarness(ttl);

    const result =
      await h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      );

    expect(
      Date.parse(result.expiresAt)
      - Date.parse(result.createdAt),
    ).toBe(ttl * 1000);
  });

  it('does not return credentials before commit', async () => {
    const h = createHarness();

    let allowCommit!: () => void;
    let callbackFinished!: () => void;

    const commitGate = new Promise<void>((resolve) => {
      allowCommit = resolve;
    });

    const callbackGate = new Promise<void>((resolve) => {
      callbackFinished = resolve;
    });

    h.transaction.mockImplementationOnce(
      async (callback) => {
        const result = await callback(h.tx);

        callbackFinished();

        await commitGate;

        h.operations.push('commit');

        return result;
      },
    );

    let settled = false;

    const pending =
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ).then((result) => {
        settled = true;
        return result;
      });

    await Promise.race([
      callbackGate,
      pending.then(() => {
        throw new Error(
          'Credentials returned before commit gate',
        );
      }),
    ]);

    try {
      expect(h.createSession).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);
      expect(h.operations).not.toContain('commit');
    } finally {
      allowCommit();
    }

    const result = await pending;

    expect(settled).toBe(true);
    expect(result.sessionId).toBe(SESSION_ID);
    expect(h.operations).toContain('commit');
  });
});

describe('Credential consistency', () => {
  it.each([
    undefined,
    null,
    '',
    'invalid',
    123,
    {},
    [],
    USER_ID + ' ',
    '11111111-1111-1111-8111-111111111111',
  ])('rejects invalid user ID %#', async (value) => {
    const h = createHarness();

    await expect(
      h.service.createForVerifiedPassword(
        value,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(INVALID_CREDENTIALS);

    expect(h.generate).not.toHaveBeenCalled();
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    '',
    'plaintext-password',
    123,
    {},
    [],
    PASSWORD_HASH + ' ',
  ])('rejects invalid password hash %#', async (value) => {
    const h = createHarness();

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        value,
      ),
    ).rejects.toMatchObject(INVALID_CREDENTIALS);

    expect(h.generate).not.toHaveBeenCalled();
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('rejects a user missing at row lock', async () => {
    const h = createHarness();

    h.queryRaw.mockResolvedValueOnce([]);

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(INVALID_CREDENTIALS);

    expect(h.findUser).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('rejects a user missing during credential recheck', async () => {
    const h = createHarness();

    h.findUser.mockResolvedValueOnce(null);

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(INVALID_CREDENTIALS);

    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it.each([
    CHANGED_HASH,
    null,
  ])('rejects changed or missing password hash %#', async (hash) => {
    const h = createHarness();

    h.findUser.mockResolvedValueOnce({
      id: USER_ID,
      passwordHash: hash,
    });

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(INVALID_CREDENTIALS);

    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    expect(h.findCurrent).not.toHaveBeenCalled();
    expect(h.findHistorical).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });
});

describe('Hash collision protection', () => {
  it('rejects an existing current hash', async () => {
    const h = createHarness();

    h.findCurrent.mockResolvedValueOnce({
      id: SESSION_ID,
    });

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.findHistorical).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('rejects an existing historical hash', async () => {
    const h = createHarness();

    h.findHistorical.mockResolvedValueOnce({
      id: SESSION_ID,
    });

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.createSession).not.toHaveBeenCalled();
  });

  it.each([
    { token: 'invalid', tokenHash: TOKEN_HASH },
    { token: TOKEN, tokenHash: 'invalid' },
    { token: TOKEN, tokenHash: 'a'.repeat(64) },
  ])('rejects inconsistent generated credentials %#', async (generated) => {
    const h = createHarness();

    h.generate.mockReturnValueOnce(generated);

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.transaction).not.toHaveBeenCalled();
  });
});

describe('Transaction failure safety', () => {
  it('rejects a commit failure without returning credentials', async () => {
    const h = createHarness();

    h.transaction.mockImplementationOnce(
      async (callback) => {
        await callback(h.tx);

        throw new Error(
          'Synthetic confidential commit failure',
        );
      },
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.createSession).toHaveBeenCalledTimes(1);
    expect(h.operations).not.toContain('commit');
  });

  it('sanitizes database creation errors', async () => {
    const h = createHarness();

    h.createSession.mockRejectedValueOnce(
      new Error(
        'Synthetic confidential database details',
      ),
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.operations).not.toContain('commit');
  });

  it('rejects invalid configured lifetime', async () => {
    const h = createHarness(3599);

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.createSession).not.toHaveBeenCalled();
  });
});

describe('Additional session creation failure coverage', () => {
  const confidentialFailure = () =>
    new Error('Synthetic confidential internal failure');

  it('sanitizes refresh-token generation failure', async () => {
    const h = createHarness();

    h.generate.mockImplementationOnce(() => {
      throw confidentialFailure();
    });

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.hashPresentedToken).not.toHaveBeenCalled();
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('sanitizes refresh-token hashing failure', async () => {
    const h = createHarness();

    h.hashPresentedToken.mockImplementationOnce(() => {
      throw confidentialFailure();
    });

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('sanitizes transaction acquisition failure', async () => {
    const h = createHarness();

    h.transaction.mockRejectedValueOnce(
      confidentialFailure(),
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.executeRaw).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('sanitizes transaction configuration failure', async () => {
    const h = createHarness();

    h.executeRaw.mockRejectedValueOnce(
      confidentialFailure(),
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.queryRaw).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('sanitizes user row lock failure', async () => {
    const h = createHarness();

    h.queryRaw.mockRejectedValueOnce(
      confidentialFailure(),
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.findUser).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('sanitizes credential lookup failure', async () => {
    const h = createHarness();

    h.findUser.mockRejectedValueOnce(
      confidentialFailure(),
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    expect(h.findCurrent).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('sanitizes advisory lock failure', async () => {
    const h = createHarness();

    h.queryRaw
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockRejectedValueOnce(confidentialFailure());

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.queryRaw).toHaveBeenCalledTimes(2);
    expect(h.findCurrent).not.toHaveBeenCalled();
    expect(h.findHistorical).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('sanitizes current hash lookup failure', async () => {
    const h = createHarness();

    h.findCurrent.mockRejectedValueOnce(
      confidentialFailure(),
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.findHistorical).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('sanitizes historical hash lookup failure', async () => {
    const h = createHarness();

    h.findHistorical.mockRejectedValueOnce(
      confidentialFailure(),
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.findCurrent).toHaveBeenCalledTimes(1);
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it.each([
    'invalid-session-id',
    'incorrect-user-id',
    'incorrect-created-at',
    'incorrect-expires-at',
    'invalid-created-at',
    'invalid-expires-at',
  ])('rejects malformed database result: %s', async (kind) => {
    const h = createHarness();

    h.createSession.mockImplementationOnce(
      async (input) => {
        const result = {
          id: SESSION_ID,
          userId: input.data.userId,
          createdAt: input.data.createdAt,
          expiresAt: input.data.expiresAt,
        };

        switch (kind) {
          case 'invalid-session-id':
            result.id = 'invalid';
            break;

          case 'incorrect-user-id':
            result.userId =
              '33333333-3333-4333-8333-333333333333';
            break;

          case 'incorrect-created-at':
            result.createdAt = new Date(
              input.data.createdAt.getTime() + 1,
            );
            break;

          case 'incorrect-expires-at':
            result.expiresAt = new Date(
              input.data.expiresAt.getTime() + 1,
            );
            break;

          case 'invalid-created-at':
            result.createdAt = new Date(NaN);
            break;

          case 'invalid-expires-at':
            result.expiresAt = new Date(NaN);
            break;
        }

        return result;
      },
    );

    await expect(
      h.service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject(UNAVAILABLE);

    expect(h.createSession).toHaveBeenCalledTimes(1);
    expect(h.operations).not.toContain('commit');
  });

  it('does not expose confidential exception details', async () => {
    const h = createHarness();

    const confidential =
      'Synthetic secret database connection details';

    h.createSession.mockRejectedValueOnce(
      new Error(confidential),
    );

    const failure = await h.service
      .createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      )
      .then(
        () => {
          throw new Error('Unexpected successful session');
        },
        (error: unknown) => error,
      );

    expect(failure).toMatchObject(UNAVAILABLE);

    const exception = failure as {
      getResponse(): unknown;
      message: string;
    };

    expect(exception.message).not.toContain(confidential);

    const response = JSON.stringify(
      exception.getResponse(),
    );

    expect(response).not.toContain(confidential);
    expect(response).not.toContain(TOKEN);
    expect(response).not.toContain(TOKEN_HASH);
    expect(response).not.toContain(PASSWORD_HASH);
  });
});
