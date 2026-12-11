import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  GoogleChallengeIssuanceService,
} from './google-challenge-issuance.service.js';

const NOW = new Date('2026-12-11T07:30:00.000Z');

const NONCE =
  Buffer.alloc(32, 17).toString('base64url');

const BINDING =
  Buffer.alloc(32, 18).toString('base64url');

const MESSAGE =
  'Google authentication is temporarily unavailable.';

function fixture() {
  const secrets = new GoogleChallengeSecretService();

  const generated = Object.freeze({
    nonce: NONCE,
    browserBinding: BINDING,
    nonceHash: secrets.hashNonce(NONCE),
    browserBindingHash:
      secrets.hashBrowserBinding(BINDING),
  });

  const generate = vi.spyOn(
    secrets,
    'generate',
  ).mockReturnValue(generated);

  const create = vi.fn(async (_args: unknown) => ({
    id: '12345678-1234-4234-8234-123456789abc',
  }));

  const queryRaw = vi.fn(async () => [
    { epochMs: BigInt(Date.now()) },
  ]);

  const executeRaw = vi.fn(async () => 0);

  const tx = {
    authGoogleChallenge: { create },
    $queryRaw: queryRaw,
    $executeRaw: executeRaw,
  };

  const transaction = vi.fn(
    async (
      callback: (client: typeof tx) => Promise<unknown>,
      _options?: unknown,
    ) => callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new GoogleChallengeIssuanceService(
    prisma,
    secrets,
  );

  return {
    service,
    generated,
    generate,
    create,
    queryRaw,
    executeRaw,
    transaction,
  };
}

async function expectUnavailable(
  operation: Promise<unknown>,
): Promise<void> {
  await expect(operation).rejects.toBeInstanceOf(
    ServiceUnavailableException,
  );

  await expect(operation).rejects.toMatchObject({
    status: 503,
    message: MESSAGE,
  });
}

describe('GoogleChallengeIssuanceService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('generates and persists one challenge', async () => {
    const f = fixture();

    await f.service.issue();

    expect(f.generate).toHaveBeenCalledTimes(1);
    expect(f.create).toHaveBeenCalledTimes(1);
  });

  it('persists only hashes and timestamps', async () => {
    const f = fixture();

    await f.service.issue();

    expect(f.create).toHaveBeenCalledWith({
      data: {
        nonceHash: f.generated.nonceHash,
        browserBindingHash:
          f.generated.browserBindingHash,
        createdAt: NOW,
        expiresAt: new Date(
          NOW.getTime() + 300_000,
        ),
      },
      select: {
        id: true,
      },
    });
  });

  it('never persists either raw secret', async () => {
    const f = fixture();

    await f.service.issue();

    const stored = JSON.stringify(
      f.create.mock.calls,
    );

    expect(stored).not.toContain(NONCE);
    expect(stored).not.toContain(BINDING);
  });

  it('sets an exact five-minute expiration', async () => {
    const f = fixture();

    const result = await f.service.issue();

    expect(result.expiresAt).toBe(
      '2026-12-11T07:35:00.000Z',
    );
  });

  it('returns the intended internal response', async () => {
    const f = fixture();

    await expect(
      f.service.issue(),
    ).resolves.toEqual({
      nonce: NONCE,
      browserBinding: BINDING,
      expiresAt: '2026-12-11T07:35:00.000Z',
      timing: {
        remainingMs: 300000,
        observedAtMs: expect.any(Number),
      },
    });
  });

  it('does not return hashes or database identifiers', async () => {
    const f = fixture();

    const result = await f.service.issue();

    expect(Object.keys(result).sort()).toEqual([
      'browserBinding',
      'expiresAt',
      'nonce',
      'timing',
    ]);
  });

  it('returns an immutable response', async () => {
    const f = fixture();

    expect(
      Object.isFrozen(await f.service.issue()),
    ).toBe(true);
  });

  it('leaves the challenge initially unconsumed', async () => {
    const f = fixture();

    await f.service.issue();

    const args = f.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };

    expect(args.data).not.toHaveProperty(
      'consumedAt',
    );
  });

  it('does not return secrets before persistence', async () => {
    const f = fixture();

    let complete!: (
      value: { id: string },
    ) => void;

    f.create.mockImplementationOnce(
      () => new Promise((resolve) => {
        complete = resolve;
      }),
    );

    let resolved = false;

    const operation = f.service.issue().then(
      (result) => {
        resolved = true;
        return result;
      },
    );

    for (let attempt = 0; attempt < 10; attempt++) {
      await Promise.resolve();
    }

    expect(f.create).toHaveBeenCalledTimes(1);
    expect(resolved).toBe(false);

    complete({
      id: '12345678-1234-4234-8234-123456789abc',
    });

    await operation;

    expect(resolved).toBe(true);
  });

  it('rejects a challenge expired during persistence', async () => {
    const f = fixture();

    f.create.mockImplementationOnce(async () => {
      vi.setSystemTime(
        new Date(NOW.getTime() + 300_000),
      );

      return { id: 'synthetic-id' };
    });

    await expectUnavailable(f.service.issue());
  });

  it('does not extend expiry after slow persistence', async () => {
    const f = fixture();

    f.create.mockImplementationOnce(async () => {
      vi.setSystemTime(
        new Date(NOW.getTime() + 10_000),
      );

      return { id: 'synthetic-id' };
    });

    const result = await f.service.issue();

    expect(result.expiresAt).toBe(
      '2026-12-11T07:35:00.000Z',
    );
  });

  it('does not access PostgreSQL if generation fails', async () => {
    const f = fixture();

    f.generate.mockImplementationOnce(() => {
      throw new Error('synthetic random failure');
    });

    await expectUnavailable(f.service.issue());

    expect(f.create).not.toHaveBeenCalled();
  });

  it.each([
    new Error('synthetic database outage'),
    new Error('synthetic connection timeout'),
    new Error('synthetic constraint failure'),
    { code: 'P2002' },
    { code: 'P2003' },
    { code: 'P2024' },
    { code: 'P2034' },
    null,
    undefined,
    'synthetic database failure',
  ])('sanitizes persistence failure %#', async (error) => {
    const f = fixture();

    f.create.mockRejectedValueOnce(error);

    await expectUnavailable(f.service.issue());

    expect(f.create).toHaveBeenCalledTimes(1);
  });

  it('does not disclose secrets in persistence errors', async () => {
    const f = fixture();

    const marker = 'SYNTHETIC_PRIVATE_DATABASE_ERROR';

    f.create.mockRejectedValueOnce(
      new Error(
        `${marker}:${NONCE}:${BINDING}`,
      ),
    );

    try {
      await f.service.issue();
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
      expect(exception.message).toBe(MESSAGE);
    }
  });

  it('generates fresh secrets for separate issuances', async () => {
    const f = fixture();

    f.generate.mockRestore();

    const first = await f.service.issue();
    const second = await f.service.issue();

    expect(first.nonce).not.toBe(second.nonce);

    expect(first.browserBinding).not.toBe(
      second.browserBinding,
    );

    expect(f.create).toHaveBeenCalledTimes(2);
  });

  it('supports independent concurrent issuances', async () => {
    const f = fixture();

    f.generate.mockRestore();

    const results = await Promise.all(
      Array.from(
        { length: 20 },
        () => f.service.issue(),
      ),
    );

    expect(
      new Set(results.map((r) => r.nonce)).size,
    ).toBe(20);

    expect(
      new Set(
        results.map((r) => r.browserBinding),
      ).size,
    ).toBe(20);

    expect(f.create).toHaveBeenCalledTimes(20);
  });

  it('uses a bounded ReadCommitted transaction', async () => {
    const f = fixture();

    await f.service.issue();

    expect(f.transaction).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      {
        isolationLevel: 'ReadCommitted',
        maxWait: 5000,
        timeout: 10000,
      },
    );

    expect(f.executeRaw).toHaveBeenCalledTimes(1);
    expect(f.queryRaw).toHaveBeenCalledTimes(2);
  });

  it('sets the transaction-local lock timeout', async () => {
    const f = fixture();

    await f.service.issue();

    expect(
      JSON.stringify(f.executeRaw.mock.calls),
    ).toContain("SET LOCAL lock_timeout = '3s'");
  });

  it('uses database time despite an application clock ahead', async () => {
    const f = fixture();

    vi.setSystemTime(new Date(NOW.getTime() + 600_000));

    f.queryRaw.mockResolvedValue([
      { epochMs: BigInt(NOW.getTime()) },
    ]);

    const result = await f.service.issue();

    expect(result.expiresAt).toBe(
      '2026-12-11T07:35:00.000Z',
    );
  });

  it('uses database time despite an application clock behind', async () => {
    const f = fixture();

    vi.setSystemTime(new Date(NOW.getTime() - 600_000));

    f.queryRaw.mockResolvedValue([
      { epochMs: BigInt(NOW.getTime()) },
    ]);

    const result = await f.service.issue();

    expect(result.expiresAt).toBe(
      '2026-12-11T07:35:00.000Z',
    );
  });

  it('rejects a backward database clock during persistence', async () => {
    const f = fixture();

    f.queryRaw
      .mockResolvedValueOnce([
        { epochMs: BigInt(NOW.getTime()) },
      ])
      .mockResolvedValueOnce([
        { epochMs: BigInt(NOW.getTime() - 1) },
      ]);

    await expectUnavailable(f.service.issue());
  });

  it.each([
    [],
    null,
    undefined,
    [{}],
    [{ epochMs: '123' }],
    [{ epochMs: 123 }],
    [{ epochMs: 0n }],
    [{ epochMs: -1n }],
    [{ epochMs: 9007199254740993n }],
    [{ epochMs: 8640000000000001n }],
    [{ epochMs: 1n }, { epochMs: 2n }],
  ])('rejects malformed database time %#', async (value) => {
    const f = fixture();

    f.queryRaw.mockResolvedValueOnce(value as never);

    await expectUnavailable(f.service.issue());

    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects database clock query failure', async () => {
    const f = fixture();

    f.queryRaw.mockRejectedValueOnce(
      new Error('synthetic clock failure'),
    );

    await expectUnavailable(f.service.issue());

    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects lock timeout configuration failure', async () => {
    const f = fixture();

    f.executeRaw.mockRejectedValueOnce(
      new Error('synthetic lock configuration failure'),
    );

    await expectUnavailable(f.service.issue());

    expect(f.queryRaw).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects transaction acquisition failure', async () => {
    const f = fixture();

    f.transaction.mockRejectedValueOnce(
      new Error('synthetic transaction acquisition failure'),
    );

    await expectUnavailable(f.service.issue());

    expect(f.create).not.toHaveBeenCalled();
  });

  it('does not return secrets when commit fails', async () => {
    const f = fixture();

    f.transaction.mockImplementationOnce(
      async (callback) => {
        await callback({
          authGoogleChallenge: { create: f.create },
          $queryRaw: f.queryRaw,
          $executeRaw: f.executeRaw,
        });

        throw new Error('synthetic commit failure');
      },
    );

    await expectUnavailable(f.service.issue());

    expect(f.create).toHaveBeenCalledTimes(1);
  });

  it('does not return secrets before transaction completion', async () => {
    const f = fixture();

    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    f.transaction.mockImplementationOnce(
      async (callback) => {
        const result = await callback({
          authGoogleChallenge: { create: f.create },
          $queryRaw: f.queryRaw,
          $executeRaw: f.executeRaw,
        });

        await gate;

        return result;
      },
    );

    let resolved = false;

    const operation = f.service.issue().then((result) => {
      resolved = true;
      return result;
    });

    for (let attempt = 0; attempt < 20; attempt++) {
      await Promise.resolve();
    }

    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.queryRaw).toHaveBeenCalledTimes(2);
    expect(resolved).toBe(false);

    release();

    await operation;

    expect(resolved).toBe(true);
  });


  it('returns immutable internal timing metadata', async () => {
    const f = fixture();
    const result = await f.service.issue();

    expect(Object.isFrozen(result.timing)).toBe(true);
    expect(result.timing.remainingMs).toBe(300000);
  });

  it('uses the final database-confirmed remaining lifetime', async () => {
    const f = fixture();

    f.queryRaw
      .mockResolvedValueOnce([
        { epochMs: BigInt(NOW.getTime()) },
      ])
      .mockResolvedValueOnce([
        { epochMs: BigInt(NOW.getTime() + 12000) },
      ]);

    const result = await f.service.issue();

    expect(result.timing.remainingMs).toBe(288000);
    expect(result.expiresAt).toBe(
      '2026-12-11T07:35:00.000Z',
    );
  });

  it.each([600000, -600000])(
    'preserves timing despite wall-clock skew %s',
    async (skew) => {
      const f = fixture();

      vi.setSystemTime(new Date(NOW.getTime() + skew));

      f.queryRaw.mockResolvedValue([
        { epochMs: BigInt(NOW.getTime()) },
      ]);

      const result = await f.service.issue();

      expect(result.timing.remainingMs).toBe(300000);
    },
  );

  it('captures monotonic time before the final clock query', async () => {
    const f = fixture();

    let monotonic = 1000;

    vi.spyOn(performance, 'now')
      .mockImplementation(() => monotonic);

    f.queryRaw
      .mockResolvedValueOnce([
        { epochMs: BigInt(NOW.getTime()) },
      ])
      .mockImplementationOnce(async () => {
        monotonic = 2000;

        return [
          { epochMs: BigInt(NOW.getTime()) },
        ];
      });

    const result = await f.service.issue();

    expect(result.timing.observedAtMs).toBe(1000);
  });

  it('rejects insufficient lifetime after database confirmation', async () => {
    const f = fixture();

    f.queryRaw
      .mockResolvedValueOnce([
        { epochMs: BigInt(NOW.getTime()) },
      ])
      .mockResolvedValueOnce([
        { epochMs: BigInt(NOW.getTime() + 299500) },
      ]);

    await expectUnavailable(f.service.issue());
  });

  it('rejects lifetime exhausted during transaction completion', async () => {
    const f = fixture();

    let monotonic = 1000;

    vi.spyOn(performance, 'now')
      .mockImplementation(() => monotonic);

    f.transaction.mockImplementationOnce(
      async (callback) => {
        const result = await callback({
          authGoogleChallenge: { create: f.create },
          $queryRaw: f.queryRaw,
          $executeRaw: f.executeRaw,
        });

        monotonic = 301000;

        return result;
      },
    );

    await expectUnavailable(f.service.issue());
  });

  it('rejects an invalid monotonic observation', async () => {
    const f = fixture();

    vi.spyOn(performance, 'now').mockReturnValue(NaN);

    await expectUnavailable(f.service.issue());
  });

  it('rejects a backward monotonic clock before delivery', async () => {
    const f = fixture();

    vi.spyOn(performance, 'now')
      .mockReturnValueOnce(1000)
      .mockReturnValue(999);

    await expectUnavailable(f.service.issue());
  });
});
