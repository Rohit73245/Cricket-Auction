import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  GoogleChallengePreflightService,
} from './google-challenge-preflight.service.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

const NONCE = Buffer.alloc(32, 1).toString('base64url');
const BINDING = Buffer.alloc(32, 2).toString('base64url');

const NONCE_HASH = 'a'.repeat(64);
const BINDING_HASH = 'b'.repeat(64);

const INVALID =
  'Invalid or expired Google authentication challenge.';

const UNAVAILABLE =
  'Google authentication is temporarily unavailable.';

function fixture() {
  const hashNonce = vi.fn(
    (_value: unknown) => NONCE_HASH,
  );

  const hashBrowserBinding = vi.fn(
    (_value: unknown) => BINDING_HASH,
  );

  const executeRaw = vi.fn(
    async (
      _strings: TemplateStringsArray,
      ..._values: unknown[]
    ) => 0,
  );

  const queryRaw = vi.fn(
    async (
      _strings: TemplateStringsArray,
      ..._values: unknown[]
    ): Promise<unknown> => [{ valid: true }],
  );

  const tx = {
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
  };

  const transaction = vi.fn(
    async (
      callback: (client: typeof tx) => Promise<unknown>,
      _options?: unknown,
    ): Promise<unknown> => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const secrets = {
    hashNonce,
    hashBrowserBinding,
  } as unknown as GoogleChallengeSecretService;

  return {
    service: new GoogleChallengePreflightService(
      prisma,
      secrets,
    ),
    hashNonce,
    hashBrowserBinding,
    executeRaw,
    queryRaw,
    transaction,
    tx,
  };
}

function validate(f: ReturnType<typeof fixture>) {
  return f.service.validate(NONCE, BINDING);
}

async function expectInvalid(operation: Promise<unknown>) {
  await expect(operation).rejects.toMatchObject({
    status: 401,
    message: INVALID,
  });
}

async function expectUnavailable(
  operation: Promise<unknown>,
) {
  await expect(operation).rejects.toMatchObject({
    status: 503,
    message: UNAVAILABLE,
  });
}

describe('GoogleChallengePreflightService', () => {
  it('returns only a frozen successful validation result', async () => {
    const f = fixture();
    const result = await validate(f);

    expect(result).toEqual({ valid: true });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.keys(result)).toEqual(['valid']);
  });

  it('hashes the nonce and browser binding independently', async () => {
    const f = fixture();

    await validate(f);

    expect(f.hashNonce)
      .toHaveBeenCalledExactlyOnceWith(NONCE);

    expect(f.hashBrowserBinding)
      .toHaveBeenCalledExactlyOnceWith(BINDING);
  });

  it('passes only hashes as SQL parameters', async () => {
    const f = fixture();

    await validate(f);

    expect(f.queryRaw).toHaveBeenCalledTimes(1);

    const [strings, ...values] =
      f.queryRaw.mock.calls[0];

    expect(values).toEqual([
      NONCE_HASH,
      BINDING_HASH,
    ]);

    expect(strings.join('')).not.toContain(NONCE);
    expect(strings.join('')).not.toContain(BINDING);
    expect(values).not.toContain(NONCE);
    expect(values).not.toContain(BINDING);
  });

  it('uses a bounded ReadCommitted transaction', async () => {
    const f = fixture();

    await validate(f);

    expect(f.transaction)
      .toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        {
          isolationLevel: 'ReadCommitted',
          maxWait: 5000,
          timeout: 10000,
        },
      );
  });

  it('sets lock and statement timeouts before lookup', async () => {
    const f = fixture();

    await validate(f);

    expect(f.executeRaw).toHaveBeenCalledTimes(2);

    const statements = f.executeRaw.mock.calls.map(
      ([strings]) => strings.join('').trim(),
    );

    expect(statements).toEqual([
      "SET LOCAL lock_timeout = '3s'",
      "SET LOCAL statement_timeout = '5s'",
    ]);

    expect(
      f.executeRaw.mock.invocationCallOrder[1],
    ).toBeLessThan(
      f.queryRaw.mock.invocationCallOrder[0],
    );
  });

  it('uses database time and all challenge validity predicates', async () => {
    const f = fixture();

    await validate(f);

    const sql = f.queryRaw.mock.calls[0][0]
      .join('PARAMETER')
      .replace(/\\s+/g, ' ');

    expect(sql).toContain('AS MATERIALIZED');
    expect(sql).toContain('clock_timestamp()');
    expect(sql).toContain("AT TIME ZONE 'UTC'");
    expect(sql).toContain("'milliseconds'");
    expect(sql).toContain('SELECT EXISTS');
    expect(sql).toContain('challenge."nonceHash" =');
    expect(sql).toContain('challenge."browserBindingHash" =');
    expect(sql).toContain('challenge."consumedAt" IS NULL');
    expect(sql).toContain('challenge."createdAt" <=');
    expect(sql).toContain('challenge."expiresAt" >');
  });

  it('does not request row locks or mutate challenge records', async () => {
    const f = fixture();

    await validate(f);

    const sql = f.queryRaw.mock.calls[0][0]
      .join(' ')
      .toUpperCase();

    expect(sql).not.toMatch(
      /FOR\\s+(UPDATE|SHARE|NO\\s+KEY|KEY)/,
    );

    expect(sql).not.toMatch(
      /\\b(INSERT|UPDATE|DELETE|TRUNCATE)\\b/,
    );
  });

  it('rejects a missing or invalid challenge uniformly', async () => {
    const f = fixture();

    f.queryRaw.mockResolvedValueOnce([
      { valid: false },
    ]);

    await expectInvalid(validate(f));
  });

  const invalidSecrets: unknown[] = [
    undefined,
    null,
    '',
    123,
    true,
    {},
    [],
    Buffer.alloc(32),
    'a'.repeat(42),
    'a'.repeat(44),
    NONCE + '=',
    '+' + NONCE.slice(1),
    '/' + NONCE.slice(1),
    ' ' + NONCE.slice(1),
    NONCE.slice(0, -1) + '\\n',
    'a'.repeat(43),
  ];

  it.each(invalidSecrets.map((value) => [value]))(
    'rejects malformed nonce %# without database access',
    async (value) => {
      const f = fixture();

      await expectInvalid(
        f.service.validate(value, BINDING),
      );

      expect(f.hashNonce).not.toHaveBeenCalled();
      expect(f.hashBrowserBinding).not.toHaveBeenCalled();
      expect(f.transaction).not.toHaveBeenCalled();
    },
  );

  it.each(invalidSecrets.map((value) => [value]))(
    'rejects malformed browser binding %# without database access',
    async (value) => {
      const f = fixture();

      await expectInvalid(
        f.service.validate(NONCE, value),
      );

      expect(f.hashNonce).not.toHaveBeenCalled();
      expect(f.hashBrowserBinding).not.toHaveBeenCalled();
      expect(f.transaction).not.toHaveBeenCalled();
    },
  );

  const malformedResults: unknown[] = [
    undefined,
    null,
    {},
    [],
    [null],
    [{}],
    [{ valid: null }],
    [{ valid: 'true' }],
    [{ valid: 1 }],
    [{ valid: 0 }],
    [{ valid: true }, { valid: false }],
  ];

  it.each(malformedResults.map((value) => [value]))(
    'rejects malformed database result %#',
    async (value) => {
      const f = fixture();

      f.queryRaw.mockResolvedValueOnce(value);

      await expectUnavailable(validate(f));
    },
  );

  it.each([
    undefined,
    null,
    'true',
    1,
    {},
  ])('rejects malformed transaction result %#', async (value) => {
    const f = fixture();

    f.transaction.mockResolvedValueOnce(value);

    await expectUnavailable(validate(f));
  });

  it('sanitizes nonce hashing failure', async () => {
    const f = fixture();

    f.hashNonce.mockImplementationOnce(() => {
      throw new Error('synthetic private hashing error');
    });

    await expectUnavailable(validate(f));

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('sanitizes browser binding hashing failure', async () => {
    const f = fixture();

    f.hashBrowserBinding.mockImplementationOnce(() => {
      throw new Error('synthetic private binding error');
    });

    await expectUnavailable(validate(f));

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('sanitizes transaction acquisition failure', async () => {
    const f = fixture();

    f.transaction.mockRejectedValueOnce(
      new Error('synthetic connection error'),
    );

    await expectUnavailable(validate(f));

    expect(f.queryRaw).not.toHaveBeenCalled();
  });

  it('rejects lock timeout configuration failure', async () => {
    const f = fixture();

    f.executeRaw.mockRejectedValueOnce(
      new Error('synthetic configuration error'),
    );

    await expectUnavailable(validate(f));

    expect(f.executeRaw).toHaveBeenCalledTimes(1);
    expect(f.queryRaw).not.toHaveBeenCalled();
  });

  it('rejects statement timeout configuration failure', async () => {
    const f = fixture();

    f.executeRaw
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(
        new Error('synthetic configuration error'),
      );

    await expectUnavailable(validate(f));

    expect(f.executeRaw).toHaveBeenCalledTimes(2);
    expect(f.queryRaw).not.toHaveBeenCalled();
  });

  it('sanitizes database query failure without retrying', async () => {
    const f = fixture();

    f.queryRaw.mockRejectedValueOnce(
      new Error('synthetic private database error'),
    );

    await expectUnavailable(validate(f));

    expect(f.queryRaw).toHaveBeenCalledTimes(1);
    expect(f.transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects transaction completion failure', async () => {
    const f = fixture();

    f.transaction.mockImplementationOnce(
      async (callback) => {
        await callback(f.tx);

        throw new Error('synthetic commit failure');
      },
    );

    await expectUnavailable(validate(f));

    expect(f.queryRaw).toHaveBeenCalledTimes(1);
  });

  it('does not resolve before transaction completion', async () => {
    const f = fixture();

    let release!: () => void;
    let reached!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const ready = new Promise<void>((resolve) => {
      reached = resolve;
    });

    f.transaction.mockImplementationOnce(
      async (callback) => {
        const result = await callback(f.tx);

        reached();

        await gate;

        return result;
      },
    );

    let resolved = false;

    const operation = validate(f).then((result) => {
      resolved = true;
      return result;
    });

    await ready;

    try {
      expect(resolved).toBe(false);
    } finally {
      release();
    }

    await expect(operation).resolves.toEqual({
      valid: true,
    });
  });

  it('does not cache a previously successful validation', async () => {
    const f = fixture();

    f.queryRaw
      .mockResolvedValueOnce([{ valid: true }])
      .mockResolvedValueOnce([{ valid: false }]);

    await expect(validate(f)).resolves.toEqual({
      valid: true,
    });

    await expectInvalid(validate(f));

    expect(f.transaction).toHaveBeenCalledTimes(2);
    expect(f.queryRaw).toHaveBeenCalledTimes(2);
  });

  it('supports independent concurrent read-only validations', async () => {
    const f = fixture();

    const results = await Promise.all(
      Array.from({ length: 5 }, () => validate(f)),
    );

    expect(results).toEqual(
      Array.from({ length: 5 }, () => ({ valid: true })),
    );

    expect(f.transaction).toHaveBeenCalledTimes(5);
    expect(f.queryRaw).toHaveBeenCalledTimes(5);
  });

  it('uses the actual domain-separated secret hashing service', async () => {
    const f = fixture();
    const secrets = new GoogleChallengeSecretService();

    const prisma = {
      $transaction: f.transaction,
    } as unknown as PrismaService;

    const service = new GoogleChallengePreflightService(
      prisma,
      secrets,
    );

    await service.validate(NONCE, BINDING);

    const [, ...values] = f.queryRaw.mock.calls[0];

    expect(values).toEqual([
      secrets.hashNonce(NONCE),
      secrets.hashBrowserBinding(BINDING),
    ]);

    expect(values[0]).not.toBe(values[1]);
  });
});
