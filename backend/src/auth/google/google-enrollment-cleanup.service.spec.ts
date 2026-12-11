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
  GOOGLE_ENROLLMENT_CLEANUP_POLICY as POLICY,
  GoogleEnrollmentCleanupService,
} from './google-enrollment-cleanup.service.js';

describe('GoogleEnrollmentCleanupService', () => {
  let service: GoogleEnrollmentCleanupService;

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

    service = new GoogleEnrollmentCleanupService({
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
      await service.cleanupExpiredEnrollments(),
    ).toEqual({
      deletedEnrollments: 12,
    });
  });

  it('returns an immutable result', async () => {
    expect(Object.isFrozen(
      await service.cleanupExpiredEnrollments(),
    )).toBe(true);
  });

  it('uses exactly one transaction', async () => {
    await service.cleanupExpiredEnrollments();

    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('uses bounded transaction options', async () => {
    await service.cleanupExpiredEnrollments();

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
    await service.cleanupExpiredEnrollments();

    expect(executeRaw).toHaveBeenCalledTimes(2);

    expect(
      executeRaw.mock.calls[0][0].join(''),
    ).toContain("SET LOCAL lock_timeout = '3s'");
  });

  it('uses the database UTC clock', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).toContain(
      "clock_timestamp() AT TIME ZONE 'UTC'",
    );
  });

  it('aligns time precision with the database schema', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).toContain(
      "date_trunc( 'milliseconds',",
    );
  });

  it('selects only expired enrollments', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).toContain(
      'enrollment."expiresAt" <= cleanup_time."now"',
    );
  });

  it('rechecks expiration during deletion', async () => {
    await service.cleanupExpiredEnrollments();

    expect(
      deletionSql().match(
        /enrollment\."expiresAt" <= cleanup_time\."now"/g,
      ),
    ).toHaveLength(2);
  });

  it('processes oldest expiration first', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).toContain(
      'ORDER BY enrollment."expiresAt" ASC, enrollment."id" ASC',
    );
  });

  it('parameterizes the maximum batch size', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).toContain('LIMIT ?');

    expect(executeRaw.mock.calls[1].slice(1)).toEqual([
      POLICY.maximumBatchSize,
    ]);
  });

  it('skips locked enrollment rows', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).toContain(
      'FOR UPDATE OF enrollment SKIP LOCKED',
    );
  });

  it('deletes only selected enrollment rows', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).toContain(
      'DELETE FROM "AuthGoogleEnrollment" AS enrollment',
    );

    expect(deletionSql()).toContain(
      'enrollment."id" = expired."id"',
    );
  });

  it('does not restrict cleanup to consumed enrollments', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).not.toContain('"consumedAt"');
  });

  it('does not reference credential hashes', async () => {
    await service.cleanupExpiredEnrollments();

    expect(deletionSql()).not.toContain('"nonceHash"');

    expect(deletionSql()).not.toContain(
      '"browserBindingHash"',
    );
  });

  it('does not modify other authentication tables', async () => {
    await service.cleanupExpiredEnrollments();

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
        await service.cleanupExpiredEnrollments(),
      ).toEqual({
        deletedEnrollments: count,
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
        service.cleanupExpiredEnrollments(),
      ).rejects.toThrow(
        'Google enrollment cleanup unavailable.',
      );
    });

    it(`rejects invalid transaction result ${index}`, async () => {
      transaction.mockResolvedValueOnce(value);

      await expect(
        service.cleanupExpiredEnrollments(),
      ).rejects.toThrow(
        'Google enrollment cleanup unavailable.',
      );
    });
  }

  it('sanitizes transaction acquisition failures', async () => {
    transaction.mockRejectedValueOnce(
      new Error('private database diagnostic'),
    );

    await expect(
      service.cleanupExpiredEnrollments(),
    ).rejects.toThrow(
      /^Google enrollment cleanup unavailable\.$/,
    );
  });

  it('does not delete when lock configuration fails', async () => {
    executeRaw.mockReset().mockRejectedValueOnce(
      new Error('private lock diagnostic'),
    );

    await expect(
      service.cleanupExpiredEnrollments(),
    ).rejects.toThrow(
      'Google enrollment cleanup unavailable.',
    );

    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it('sanitizes deletion failures', async () => {
    executeRaw.mockReset()
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(
        new Error('private enrollment diagnostic'),
      );

    await expect(
      service.cleanupExpiredEnrollments(),
    ).rejects.toThrow(
      /^Google enrollment cleanup unavailable\.$/,
    );
  });

  it('does not start a transaction after cancellation', async () => {
    const controller = new AbortController();

    controller.abort();

    expect(
      await service.cleanupExpiredEnrollments(
        controller.signal,
      ),
    ).toEqual({
      deletedEnrollments: 0,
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
      await service.cleanupExpiredEnrollments(
        controller.signal,
      ),
    ).toEqual({
      deletedEnrollments: 0,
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
      await service.cleanupExpiredEnrollments(
        controller.signal,
      ),
    ).toEqual({
      deletedEnrollments: 0,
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
      await service.cleanupExpiredEnrollments(
        controller.signal,
      ),
    ).toEqual({
      deletedEnrollments: 12,
    });
  });

  it('does not start a second batch automatically', async () => {
    executeRaw.mockReset()
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(500);

    await service.cleanupExpiredEnrollments();

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });
});
