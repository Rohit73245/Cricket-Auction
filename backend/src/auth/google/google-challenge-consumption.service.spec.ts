import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  GoogleChallengeConsumptionService,
} from './google-challenge-consumption.service.js';

const NONCE =
  Buffer.alloc(32, 17).toString('base64url');

const BINDING =
  Buffer.alloc(32, 18).toString('base64url');

const ID =
  '12345678-1234-4234-8234-123456789abc';

const INVALID_MESSAGE =
  'Invalid or expired Google authentication challenge.';

const UNAVAILABLE_MESSAGE =
  'Google authentication is temporarily unavailable.';

function fixture() {
  const secrets = new GoogleChallengeSecretService();

  const hashNonce = vi.spyOn(secrets, 'hashNonce');

  const hashBrowserBinding = vi.spyOn(
    secrets,
    'hashBrowserBinding',
  );

  const queryRaw = vi.fn(
    async (
      _sql: TemplateStringsArray,
      ..._values: unknown[]
    ) => [{ id: ID }],
  );

  const executeRaw = vi.fn(
    async (
      _sql: TemplateStringsArray,
      ..._values: unknown[]
    ) => 1,
  );

  const tx = {
    $queryRaw: queryRaw,
    $executeRaw: executeRaw,
  };

  const transaction = vi.fn(
    async (
      callback: (
        transaction: typeof tx,
      ) => Promise<boolean>,
      _options: unknown,
    ) => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service =
    new GoogleChallengeConsumptionService(
      prisma,
      secrets,
    );

  return {
    service,
    secrets,
    hashNonce,
    hashBrowserBinding,
    queryRaw,
    executeRaw,
    transaction,
  };
}

async function expectInvalid(
  operation: Promise<unknown>,
): Promise<void> {
  await expect(operation).rejects.toBeInstanceOf(
    UnauthorizedException,
  );

  await expect(operation).rejects.toMatchObject({
    status: 401,
    message: INVALID_MESSAGE,
  });
}

async function expectUnavailable(
  operation: Promise<unknown>,
): Promise<void> {
  await expect(operation).rejects.toBeInstanceOf(
    ServiceUnavailableException,
  );

  await expect(operation).rejects.toMatchObject({
    status: 503,
    message: UNAVAILABLE_MESSAGE,
  });
}

describe('GoogleChallengeConsumptionService', () => {
  it('consumes a valid challenge', async () => {
    const f = fixture();

    await expect(
      f.service.consume(NONCE, BINDING),
    ).resolves.toEqual({
      consumed: true,
    });
  });

  it('returns an immutable response', async () => {
    const f = fixture();

    expect(
      Object.isFrozen(
        await f.service.consume(NONCE, BINDING),
      ),
    ).toBe(true);
  });

  it('returns no secrets or database identifiers', async () => {
    const f = fixture();

    const result = await f.service.consume(
      NONCE,
      BINDING,
    );

    expect(Object.keys(result)).toEqual([
      'consumed',
    ]);
  });

  it('uses one bounded ReadCommitted transaction', async () => {
    const f = fixture();

    await f.service.consume(NONCE, BINDING);

    expect(f.transaction).toHaveBeenCalledTimes(1);

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'ReadCommitted',
        maxWait: 5000,
        timeout: 10000,
      },
    );
  });

  it('sets a three-second lock timeout', async () => {
    const f = fixture();

    await f.service.consume(NONCE, BINDING);

    const sql =
      f.executeRaw.mock.calls[0][0].join('');

    expect(sql).toContain(
      "SET LOCAL lock_timeout = '3s'",
    );
  });

  it('locks the matching unconsumed challenge', async () => {
    const f = fixture();

    await f.service.consume(NONCE, BINDING);

    const [sql, ...values] =
      f.queryRaw.mock.calls[0];

    const text = sql.join('?');

    expect(text).toContain('FOR UPDATE');

    expect(text).toContain(
      '"nonceHash" = ?',
    );

    expect(text).toContain(
      '"browserBindingHash" = ?',
    );

    expect(text).toContain(
      '"consumedAt" IS NULL',
    );

    expect(values).toEqual([
      f.secrets.hashNonce(NONCE),
      f.secrets.hashBrowserBinding(BINDING),
    ]);
  });

  it('uses database time for expiration and consumption', async () => {
    const f = fixture();

    await f.service.consume(NONCE, BINDING);

    const sql =
      f.executeRaw.mock.calls[1][0].join('?');

    expect(sql).toContain('clock_timestamp()');

    expect(sql).toContain(
      "AT TIME ZONE 'UTC'",
    );

    expect(sql).toContain('AS MATERIALIZED');

    expect(sql).toContain(
      "date_trunc(",
    );

    expect(sql).toContain(
      'challenge."createdAt" <= challenge_time."now"',
    );

    expect(sql).toContain(
      'challenge."expiresAt" > challenge_time."now"',
    );

    expect(sql).toContain(
      'SET "consumedAt" = challenge_time."now"',
    );
  });

  it('rechecks identity, hashes and consumption state', async () => {
    const f = fixture();

    await f.service.consume(NONCE, BINDING);

    const [sql, ...values] =
      f.executeRaw.mock.calls[1];

    const text = sql.join('?');

    expect(text).toContain(
      'challenge."id" = ?::uuid',
    );

    expect(text).toContain(
      'challenge."nonceHash" = ?',
    );

    expect(text).toContain(
      'challenge."browserBindingHash" = ?',
    );

    expect(text).toContain(
      'challenge."consumedAt" IS NULL',
    );

    expect(values).toEqual([
      ID,
      f.secrets.hashNonce(NONCE),
      f.secrets.hashBrowserBinding(BINDING),
    ]);
  });

  it('acquires the lock before evaluating database time', async () => {
    const f = fixture();

    await f.service.consume(NONCE, BINDING);

    expect(
      f.executeRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.queryRaw.mock.invocationCallOrder[0],
    );

    expect(
      f.queryRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.executeRaw.mock.invocationCallOrder[1],
    );
  });

  it('does not send raw secrets to PostgreSQL', async () => {
    const f = fixture();

    await f.service.consume(NONCE, BINDING);

    const calls = JSON.stringify([
      f.queryRaw.mock.calls,
      f.executeRaw.mock.calls,
    ]);

    expect(calls).not.toContain(NONCE);
    expect(calls).not.toContain(BINDING);
  });

  it.each([
    'unknown nonce',
    'incorrect browser binding',
    'already consumed challenge',
  ])('rejects unmatched challenge: %s', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValueOnce([]);

    await expectInvalid(
      f.service.consume(NONCE, BINDING),
    );

    expect(f.executeRaw).toHaveBeenCalledTimes(1);
  });

  it.each([
    'expired challenge',
    'future creation timestamp',
    'challenge expired while waiting for lock',
  ])('rejects unsuccessful conditional update: %s', async () => {
    const f = fixture();

    f.executeRaw
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);

    await expectInvalid(
      f.service.consume(NONCE, BINDING),
    );
  });

  it('fails closed if multiple rows are returned', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValueOnce([
      { id: ID },
      { id: ID },
    ]);

    await expectUnavailable(
      f.service.consume(NONCE, BINDING),
    );

    expect(f.executeRaw).toHaveBeenCalledTimes(1);
  });

  it.each([2, -1, NaN, Infinity])(
    'rejects unexpected update count %s',
    async (count) => {
      const f = fixture();

      f.executeRaw
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(count);

      await expectUnavailable(
        f.service.consume(NONCE, BINDING),
      );
    },
  );

  const invalidValues: unknown[] = [
    undefined,
    null,
    false,
    true,
    123,
    {},
    [],
    Buffer.alloc(32),
    '',
    'invalid',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + 'B',
    NONCE + '=',
    NONCE + '\n',
    ' ' + NONCE,
    NONCE + ' ',
    'A'.repeat(8193),
  ];

  it.each(invalidValues.map((value) => [value]))(
    'rejects malformed nonce %# before database access',
    async (value) => {
      const f = fixture();

      await expectInvalid(
        f.service.consume(value, BINDING),
      );

      expect(f.transaction).not.toHaveBeenCalled();
      expect(f.hashNonce).not.toHaveBeenCalled();
      expect(
        f.hashBrowserBinding,
      ).not.toHaveBeenCalled();
    },
  );

  it.each(invalidValues.map((value) => [value]))(
    'rejects malformed browser binding %# before database access',
    async (value) => {
      const f = fixture();

      await expectInvalid(
        f.service.consume(NONCE, value),
      );

      expect(f.transaction).not.toHaveBeenCalled();
      expect(f.hashNonce).not.toHaveBeenCalled();
      expect(
        f.hashBrowserBinding,
      ).not.toHaveBeenCalled();
    },
  );

  it('fails closed if nonce hashing fails', async () => {
    const f = fixture();

    f.hashNonce.mockImplementationOnce(() => {
      throw new Error('synthetic hash failure');
    });

    await expectUnavailable(
      f.service.consume(NONCE, BINDING),
    );

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('fails closed if binding hashing fails', async () => {
    const f = fixture();

    f.hashBrowserBinding.mockImplementationOnce(() => {
      throw new Error('synthetic hash failure');
    });

    await expectUnavailable(
      f.service.consume(NONCE, BINDING),
    );

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('sanitizes lock configuration failures', async () => {
    const f = fixture();

    f.executeRaw.mockRejectedValueOnce(
      new Error('synthetic configuration failure'),
    );

    await expectUnavailable(
      f.service.consume(NONCE, BINDING),
    );

    expect(f.queryRaw).not.toHaveBeenCalled();
  });

  it('sanitizes row lock failures', async () => {
    const f = fixture();

    f.queryRaw.mockRejectedValueOnce({
      code: '55P03',
    });

    await expectUnavailable(
      f.service.consume(NONCE, BINDING),
    );

    expect(f.executeRaw).toHaveBeenCalledTimes(1);
  });

  it('sanitizes update failures', async () => {
    const f = fixture();

    f.executeRaw
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(
        new Error('synthetic update failure'),
      );

    await expectUnavailable(
      f.service.consume(NONCE, BINDING),
    );
  });

  it.each([
    new Error('synthetic database outage'),
    { code: 'P2024' },
    { code: 'P2034' },
    { code: '40001' },
    { code: '55P03' },
    null,
    undefined,
  ])('sanitizes transaction failure %#', async (error) => {
    const f = fixture();

    f.transaction.mockRejectedValueOnce(error);

    await expectUnavailable(
      f.service.consume(NONCE, BINDING),
    );

    expect(f.transaction).toHaveBeenCalledTimes(1);
  });

  it('does not report success before transaction completion', async () => {
    const f = fixture();

    let commit!: () => void;

    const gate = new Promise<void>((resolve) => {
      commit = resolve;
    });

    const original =
      f.transaction.getMockImplementation()!;

    f.transaction.mockImplementationOnce(
      async (callback, options) => {
        const result = await original(
          callback,
          options,
        );

        await gate;

        return result;
      },
    );

    let completed = false;

    const operation = f.service
      .consume(NONCE, BINDING)
      .then((result) => {
        completed = true;
        return result;
      });

    await Promise.resolve();

    expect(completed).toBe(false);

    commit();

    await expect(operation).resolves.toEqual({
      consumed: true,
    });
  });

  it('rejects a failed commit after successful update', async () => {
    const f = fixture();

    const original =
      f.transaction.getMockImplementation()!;

    f.transaction.mockImplementationOnce(
      async (callback, options) => {
        await original(callback, options);

        throw new Error('synthetic commit failure');
      },
    );

    await expectUnavailable(
      f.service.consume(NONCE, BINDING),
    );
  });

  it('does not expose sensitive database error details', async () => {
    const f = fixture();

    const marker = 'SYNTHETIC_PRIVATE_ERROR';

    f.transaction.mockRejectedValueOnce(
      new Error(`${marker}:${NONCE}:${BINDING}`),
    );

    try {
      await f.service.consume(NONCE, BINDING);

      throw new Error('Expected rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      const exception =
        error as ServiceUnavailableException;

      const response = JSON.stringify(
        exception.getResponse(),
      );

      expect(response).not.toContain(marker);
      expect(response).not.toContain(NONCE);
      expect(response).not.toContain(BINDING);
      expect(exception.cause).toBeUndefined();
    }
  });
});
