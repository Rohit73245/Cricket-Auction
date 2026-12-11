import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

import { SessionCreationService } from './session-creation.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const IDENTITY_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_USER_ID = '44444444-4444-4444-8444-444444444444';
const SUBJECT = 'google-subject-123456789';
const TOKEN = Buffer.alloc(32, 7).toString('base64url');
const HASH = createHash('sha256').update(TOKEN).digest('hex');
const TTL = 30 * 24 * 60 * 60;

function fixture() {
  const events: string[] = [];

  const executeRaw = vi.fn(async (..._args: unknown[]) => {
    events.push('configure');
    return 0;
  });

  const queryRaw = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);

  queryRaw
    .mockImplementationOnce(async () => {
      events.push('user-lock');
      return [{ id: USER_ID }];
    })
    .mockImplementationOnce(async () => {
      events.push('identity-lock');
      return [{ id: IDENTITY_ID, userId: USER_ID }];
    })
    .mockImplementationOnce(async () => {
      events.push('hash-lock');
      return [{ acquired: 1 }];
    });

  const current = vi.fn(async (): Promise<unknown> => {
    events.push('current-hash');
    return null;
  });

  const historical = vi.fn(async (): Promise<unknown> => {
    events.push('historical-hash');
    return null;
  });

  const create = vi.fn(async (args: {
    data: {
      userId: string;
      createdAt: Date;
      expiresAt: Date;
    };
  }) => {
    events.push('session-create');
    return {
      id: SESSION_ID,
      userId: args.data.userId,
      createdAt: args.data.createdAt,
      expiresAt: args.data.expiresAt,
    };
  });

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
    authSession: {
      findUnique: current,
      create,
    },
    authRefreshTokenHistory: {
      findUnique: historical,
    },
  };

  const transaction = vi.fn(async (
    operation: (client: typeof tx) => Promise<unknown>,
    _options: unknown,
  ) => {
    events.push('transaction-start');
    const result = await operation(tx);
    events.push('transaction-commit');
    return result;
  });

  const generate = vi.fn(() => ({
    token: TOKEN,
    tokenHash: HASH,
  }));

  const hashPresentedToken = vi.fn(
    (_token: unknown): string => HASH,
  );

  const service = new SessionCreationService(
    { $transaction: transaction } as unknown as
      ConstructorParameters<typeof SessionCreationService>[0],
    { generate, hashPresentedToken } as unknown as
      ConstructorParameters<typeof SessionCreationService>[1],
    { refreshTokenTtlSeconds: TTL } as
      ConstructorParameters<typeof SessionCreationService>[2],
  );

  return {
    service,
    events,
    tx,
    transaction,
    executeRaw,
    queryRaw,
    current,
    historical,
    create,
    generate,
    hashPresentedToken,
    run: () => service.createForVerifiedGoogle(USER_ID, SUBJECT),
  };
}

describe('Google session creation', () => {
  it('creates a frozen session with fixed 30-day expiry', async () => {
    const f = fixture();
    const result = await f.run();

    expect(result).toEqual({
      sessionId: SESSION_ID,
      userId: USER_ID,
      refreshToken: TOKEN,
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(
      Date.parse(result.expiresAt) -
      Date.parse(result.createdAt),
    ).toBe(TTL * 1000);

    expect(f.events).toEqual([
      'transaction-start',
      'configure',
      'user-lock',
      'identity-lock',
      'hash-lock',
      'current-hash',
      'historical-hash',
      'session-create',
      'transaction-commit',
    ]);

    expect(f.create).toHaveBeenCalledWith({
      data: {
        userId: USER_ID,
        refreshTokenHash: HASH,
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
  });

  it('locks the exact Google subject and user using parameters', async () => {
    const f = fixture();
    await f.run();

    const call = f.queryRaw.mock.calls[1];
    const sql = (call[0] as readonly string[]).join('?');

    expect(sql).toContain('FROM "AuthIdentity"');
    expect(sql).toContain('"provider" = \'GOOGLE\'');
    expect(sql).toContain('"providerUserId"');
    expect(sql).toContain('"userId"');
    expect(sql).toContain('FOR UPDATE');
    expect(sql).not.toContain(SUBJECT);
    expect(call.slice(1)).toEqual([SUBJECT, USER_ID]);
  });

  it('uses bounded transaction options', async () => {
    const f = fixture();
    await f.run();

    expect(f.transaction.mock.calls[0][1]).toEqual({
      isolationLevel: 'ReadCommitted',
      maxWait: 5000,
      timeout: 10000,
    });

    expect(
      (f.executeRaw.mock.calls[0][0] as readonly string[]).join(''),
    ).toContain("SET LOCAL lock_timeout = '3s'");
  });

  it.each([
    null, undefined, '', 'invalid', 123, {}, [],
  ].map((value) => ({ value })))(
    'rejects invalid user ID %# before token generation',
    async ({ value }) => {
    const f = fixture();

    await expect(
      f.service.createForVerifiedGoogle(value, SUBJECT),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.generate).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it.each([
    null, undefined, '', 123, {}, [],
    'contains space', 'subject\n',
    'x'.repeat(256),
  ].map((value) => ({ value })))(
    'rejects invalid Google subject %# before database access',
    async ({ value }) => {
    const f = fixture();

    await expect(
      f.service.createForVerifiedGoogle(USER_ID, value),
    ).rejects.toMatchObject({ status: 401 });

    expect(f.generate).not.toHaveBeenCalled();
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects a missing user', async () => {
    const f = fixture();
    f.queryRaw.mockReset().mockResolvedValueOnce([]);

    await expect(f.run()).rejects.toMatchObject({ status: 401 });

    expect(f.queryRaw).toHaveBeenCalledTimes(1);
    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects a missing or reassigned Google identity', async () => {
    const f = fixture();

    f.queryRaw.mockReset()
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockResolvedValueOnce([]);

    await expect(f.run()).rejects.toMatchObject({ status: 401 });

    expect(f.current).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'invalid identity ID',
      rows: [{ id: 'invalid', userId: USER_ID }],
    },
    {
      label: 'incorrect identity owner',
      rows: [{ id: IDENTITY_ID, userId: OTHER_USER_ID }],
    },
    {
      label: 'missing identity owner',
      rows: [{ id: IDENTITY_ID }],
    },
    {
      label: 'duplicate identity records',
      rows: [
        { id: IDENTITY_ID, userId: USER_ID },
        { id: IDENTITY_ID, userId: USER_ID },
      ],
    },
  ])('rejects malformed identity results: $label', async ({ rows }) => {
    const f = fixture();

    f.queryRaw.mockReset()
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockResolvedValueOnce(rows);

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects a current refresh-token hash collision', async () => {
    const f = fixture();
    f.current.mockResolvedValueOnce({ id: SESSION_ID });

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.historical).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects a historical refresh-token hash collision', async () => {
    const f = fixture();
    f.historical.mockResolvedValueOnce({ id: SESSION_ID });

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects a malformed generated refresh token', async () => {
    const f = fixture();

    f.generate.mockReturnValueOnce({
      token: 'invalid',
      tokenHash: HASH,
    });

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects a malformed generated refresh hash', async () => {
    const f = fixture();

    f.generate.mockReturnValueOnce({
      token: TOKEN,
      tokenHash: 'invalid',
    });

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('rejects inconsistent generated refresh credentials', async () => {
    const f = fixture();
    f.hashPresentedToken.mockReturnValueOnce('a'.repeat(64));

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('sanitizes refresh-token generation failure', async () => {
    const f = fixture();

    f.generate.mockImplementationOnce(() => {
      throw new Error('Private token generation error');
    });

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('sanitizes transaction configuration failure', async () => {
    const f = fixture();

    f.executeRaw.mockRejectedValueOnce(
      new Error('Private transaction configuration error'),
    );

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.queryRaw).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  it('sanitizes identity locking failure', async () => {
    const f = fixture();

    f.queryRaw.mockReset()
      .mockResolvedValueOnce([{ id: USER_ID }])
      .mockRejectedValueOnce(new Error('Private identity lock error'));

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.create).not.toHaveBeenCalled();
  });

  it('sanitizes session persistence failure', async () => {
    const f = fixture();

    f.create.mockRejectedValueOnce(
      new Error('Private persistence error'),
    );

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.events).not.toContain('transaction-commit');
  });

  it('does not return credentials when commit fails', async () => {
    const f = fixture();

    f.transaction.mockImplementationOnce(async (operation) => {
      await operation(f.tx);
      throw new Error('Private commit error');
    });

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.create).toHaveBeenCalledTimes(1);
  });

  it('rejects a persisted session belonging to another user', async () => {
    const f = fixture();

    f.create.mockImplementationOnce(async ({ data }) => ({
      id: SESSION_ID,
      userId: OTHER_USER_ID,
      createdAt: data.createdAt,
      expiresAt: data.expiresAt,
    }));

    await expect(f.run()).rejects.toMatchObject({ status: 503 });

    expect(f.events).not.toContain('transaction-commit');
  });

  it('rejects an invalid persisted session ID', async () => {
    const f = fixture();

    f.create.mockImplementationOnce(async ({ data }) => ({
      id: 'invalid',
      userId: USER_ID,
      createdAt: data.createdAt,
      expiresAt: data.expiresAt,
    }));

    await expect(f.run()).rejects.toMatchObject({ status: 503 });
  });

  it('rejects a changed persisted expiry', async () => {
    const f = fixture();

    f.create.mockImplementationOnce(async ({ data }) => ({
      id: SESSION_ID,
      userId: USER_ID,
      createdAt: data.createdAt,
      expiresAt: new Date(data.expiresAt.getTime() + 1000),
    }));

    await expect(f.run()).rejects.toMatchObject({ status: 503 });
  });

  it('rejects a changed persisted creation time', async () => {
    const f = fixture();

    f.create.mockImplementationOnce(async ({ data }) => ({
      id: SESSION_ID,
      userId: USER_ID,
      createdAt: new Date(data.createdAt.getTime() + 1000),
      expiresAt: data.expiresAt,
    }));

    await expect(f.run()).rejects.toMatchObject({ status: 503 });
  });
});
