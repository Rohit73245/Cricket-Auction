import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  GOOGLE_CHALLENGE_CLEANUP_POLICY as POLICY,
  GoogleChallengeCleanupService,
} from './google-challenge-cleanup.service.js';

describe('GoogleChallengeCleanupService', () => {
  let service: GoogleChallengeCleanupService;

  let executeRaw: ReturnType<typeof vi.fn>;
  let transaction: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    executeRaw = vi.fn()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(12);

    transaction = vi.fn(
      async (callback) => callback({
        $executeRaw: executeRaw,
      }),
    );

    service = new GoogleChallengeCleanupService({
      $transaction: transaction,
    } as unknown as PrismaService);
  });

  function deletionSql(): string {
    return executeRaw.mock.calls[1][0]
      .join('?')
      .replace(/\s+/g, ' ')
      .trim();
  }

  it('uses a bounded batch of 500 records', () => {
    expect(POLICY.maximumBatchSize).toBe(500);
  });

  it('defines a five-minute cleanup interval', () => {
    expect(POLICY.intervalMs).toBe(300000);
  });

  it('freezes the cleanup policy', () => {
    expect(Object.isFrozen(POLICY)).toBe(true);
  });

  it('returns the committed deletion count', async () => {
    expect(
      await service.cleanupExpiredChallenges(),
    ).toEqual({
      deletedChallenges: 12,
    });
  });

  it('returns an immutable result', async () => {
    expect(Object.isFrozen(
      await service.cleanupExpiredChallenges(),
    )).toBe(true);
  });

  it('uses exactly one transaction', async () => {
    await service.cleanupExpiredChallenges();

    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('uses bounded transaction options', async () => {
    await service.cleanupExpiredChallenges();

    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'ReadCommitted',
        maxWait: 5000,
        timeout: 10000,
      },
    );
  });

  it('configures the lock timeout before deletion', async () => {
    await service.cleanupExpiredChallenges();

    expect(executeRaw).toHaveBeenCalledTimes(2);

    expect(
      executeRaw.mock.calls[0][0].join(''),
    ).toContain("SET LOCAL lock_timeout = '3s'");
  });

  it('uses the database UTC clock', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).toContain(
      "clock_timestamp() AT TIME ZONE 'UTC'",
    );
  });

  it('aligns time precision with the database schema', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).toContain(
      "date_trunc( 'milliseconds',",
    );
  });

  it('selects only expired challenges', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).toContain(
      'challenge."expiresAt" <= cleanup_time."now"',
    );
  });

  it('rechecks expiration during deletion', async () => {
    await service.cleanupExpiredChallenges();

    expect(
      deletionSql().match(
        /challenge\."expiresAt" <= cleanup_time\."now"/g,
      ),
    ).toHaveLength(2);
  });

  it('processes oldest expiration first', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).toContain(
      'ORDER BY challenge."expiresAt" ASC, challenge."id" ASC',
    );
  });

  it('parameterizes the maximum batch size', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).toContain('LIMIT ?');

    expect(executeRaw.mock.calls[1].slice(1)).toEqual([
      POLICY.maximumBatchSize,
    ]);
  });

  it('skips locked challenge rows', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).toContain(
      'FOR UPDATE OF challenge SKIP LOCKED',
    );
  });

  it('deletes only selected challenge rows', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).toContain(
      'DELETE FROM "AuthGoogleChallenge" AS challenge',
    );

    expect(deletionSql()).toContain(
      'challenge."id" = expired."id"',
    );
  });

  it('does not restrict cleanup to consumed challenges', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).not.toContain('"consumedAt"');
  });

  it('does not reference credential hashes', async () => {
    await service.cleanupExpiredChallenges();

    expect(deletionSql()).not.toContain('"nonceHash"');

    expect(deletionSql()).not.toContain(
      '"browserBindingHash"',
    );
  });

  it('does not modify other authentication tables', async () => {
    await service.cleanupExpiredChallenges();

    for (const table of [
      '"User"',
      '"AuthSession"',
      '"Session"',
      '"AuthToken"',
      '"AuthIdentity"',
      '"AuthLoginAttempt"',
      '"AuthLoginThrottle"',
    ]) {
      expect(deletionSql()).not.toContain(table);
    }
  });

  it.each([0, 1, 499, 500])(
    'accepts a valid deletion count of %i',
    async (count) => {
      executeRaw.mockReset()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(count);

      expect(
        await service.cleanupExpiredChallenges(),
      ).toEqual({
        deletedChallenges: count,
      });
    },
  );

  const invalidCounts: unknown[] = [
    -1,
    501,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    null,
    undefined,
    '12',
    {},
    [],
    true,
    12n,
  ];

  for (const [index, value] of invalidCounts.entries()) {
    it(`rejects invalid deletion count ${index}`, async () => {
      executeRaw.mockReset()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(value);

      await expect(
        service.cleanupExpiredChallenges(),
      ).rejects.toThrow(
        'Google challenge cleanup unavailable.',
      );
    });

    it(`rejects invalid transaction result ${index}`, async () => {
      transaction.mockResolvedValueOnce(value);

      await expect(
        service.cleanupExpiredChallenges(),
      ).rejects.toThrow(
        'Google challenge cleanup unavailable.',
      );
    });
  }

  it('sanitizes transaction acquisition failures', async () => {
    transaction.mockRejectedValueOnce(
      new Error('private database diagnostic'),
    );

    await expect(
      service.cleanupExpiredChallenges(),
    ).rejects.toThrow(
      /^Google challenge cleanup unavailable\.$/,
    );
  });

  it('does not delete when lock configuration fails', async () => {
    executeRaw.mockReset().mockRejectedValueOnce(
      new Error('private lock diagnostic'),
    );

    await expect(
      service.cleanupExpiredChallenges(),
    ).rejects.toThrow(
      'Google challenge cleanup unavailable.',
    );

    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it('sanitizes deletion failures', async () => {
    executeRaw.mockReset()
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(
        new Error('private challenge diagnostic'),
      );

    await expect(
      service.cleanupExpiredChallenges(),
    ).rejects.toThrow(
      /^Google challenge cleanup unavailable\.$/,
    );
  });

  it('does not start a transaction after cancellation', async () => {
    const controller = new AbortController();

    controller.abort();

    expect(
      await service.cleanupExpiredChallenges(
        controller.signal,
      ),
    ).toEqual({
      deletedChallenges: 0,
    });

    expect(transaction).not.toHaveBeenCalled();
  });

  it('checks cancellation after transaction acquisition', async () => {
    const controller = new AbortController();

    transaction.mockImplementationOnce(
      async (callback) => {
        controller.abort();

        return callback({
          $executeRaw: executeRaw,
        });
      },
    );

    expect(
      await service.cleanupExpiredChallenges(
        controller.signal,
      ),
    ).toEqual({
      deletedChallenges: 0,
    });

    expect(executeRaw).not.toHaveBeenCalled();
  });

  it('checks cancellation after lock configuration', async () => {
    const controller = new AbortController();

    executeRaw.mockReset().mockImplementationOnce(
      async () => {
        controller.abort();
        return 0;
      },
    );

    expect(
      await service.cleanupExpiredChallenges(
        controller.signal,
      ),
    ).toEqual({
      deletedChallenges: 0,
    });

    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it('allows active deletion to settle during shutdown', async () => {
    const controller = new AbortController();

    executeRaw.mockReset()
      .mockResolvedValueOnce(0)
      .mockImplementationOnce(async () => {
        controller.abort();
        return 12;
      });

    expect(
      await service.cleanupExpiredChallenges(
        controller.signal,
      ),
    ).toEqual({
      deletedChallenges: 12,
    });
  });

  it('does not start a second batch automatically', async () => {
    executeRaw.mockReset()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(500);

    await service.cleanupExpiredChallenges();

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });
});
