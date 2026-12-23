import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../prisma.service.js';

import {
  AuthSchemaReadinessError,
  AuthSchemaReadinessService,
} from './auth-schema-readiness.service.js';

const EXPECTED_PROBES = [
  {
    table: 'User',
    columns: [
      'id',
      'fullName',
      'username',
      'usernameNormalized',
      'email',
      'passwordHash',
      'emailVerifiedAt',
      'createdAt',
      'updatedAt',
    ],
  },
  {
    table: 'AuthSession',
    columns: [
      'id',
      'userId',
      'refreshTokenHash',
      'expiresAt',
      'revokedAt',
      'lastUsedAt',
      'createdAt',
      'updatedAt',
      'browserContextId',
      'creationOperationId',
      'isContextAuthoritative',
      'authorityReleasedAtRevision',
      'refreshCookieSlot',
      'refreshGeneration',
    ],
  },
  {
    table: 'AuthIdentity',
    columns: [
      'id',
      'userId',
      'provider',
      'providerUserId',
      'createdAt',
      'updatedAt',
    ],
  },
  {
    table: 'AuthToken',
    columns: [
      'id',
      'userId',
      'tokenHash',
      'purpose',
      'expiresAt',
      'usedAt',
      'createdAt',
    ],
  },
  {
    table: 'AuthRefreshTokenHistory',
    columns: [
      'id',
      'sessionId',
      'tokenHash',
      'consumedAt',
      'refreshCookieSlot',
      'refreshGeneration',
      'rotationOperationId',
    ],
  },
  {
    table: 'AuthLoginThrottle',
    columns: ['key', 'sequence', 'createdAt', 'updatedAt'],
  },
  {
    table: 'AuthLoginAttempt',
    columns: [
      'id',
      'throttleKey',
      'status',
      'createdAt',
      'expiresAt',
      'failedAt',
      'failureSequence',
    ],
  },
  {
    table: 'AuthGoogleChallenge',
    columns: [
      'id',
      'nonceHash',
      'browserBindingHash',
      'createdAt',
      'expiresAt',
      'consumedAt',
      'cookieSlot',
      'operationId',
      'consumptionOperationId',
      'consumptionGoogleSubject',
    ],
  },
  {
    table: 'AuthGoogleEnrollment',
    columns: [
      'id',
      'tokenHash',
      'browserBindingHash',
      'subject',
      'email',
      'emailOwnership',
      'createdAt',
      'expiresAt',
      'consumedAt',
      'fullName',
      'cookieSlot',
      'operationId',
    ],
  },
  {
    table: 'AuthBrowserContext',
    columns: [
      'id',
      'credentialHash',
      'cookieSlot',
      'status',
      'revision',
      'createdAt',
      'updatedAt',
      'expiresAt',
      'supersededAt',
    ],
  },
  {
    table: 'AuthOperation',
    columns: [
      'id',
      'contextId',
      'kind',
      'status',
      'recoveryTokenHash',
      'recoveryCookieSlot',
      'expectedContextRevision',
      'userId',
      'sessionId',
      'createdAt',
      'updatedAt',
      'expiresAt',
      'processingDeadlineAt',
      'credentialConfirmedAt',
      'accountCommittedAt',
      'committedAt',
      'acknowledgedAt',
      'resolvedAt',
      'successorOperationId',
      'refreshOutcome',
    ],
  },
  {
    table: 'AuthPreparationRequest',
    columns: [
      'contextId',
      'requestId',
      'contextRevision',
      'kind',
      'status',
      'operationId',
      'createdAt',
      'cancelledAt',
    ],
  },
];

function createFixture() {
  const queryRaw = vi.fn(
    async (
      _strings: TemplateStringsArray,
      ..._values: unknown[]
    ): Promise<unknown[]> => [],
  );

  const prisma = {
    $queryRaw: queryRaw,
  } as unknown as PrismaService;

  const service = new AuthSchemaReadinessService(prisma);

  return {
    queryRaw,
    service,
  };
}

describe('AuthSchemaReadinessService', () => {
  it('completes all twelve probes successfully', async () => {
    const { service, queryRaw } = createFixture();

    await expect(service.assertReady()).resolves.toBeUndefined();

    expect(queryRaw).toHaveBeenCalledTimes(EXPECTED_PROBES.length);
  });

  describe('static read-only SQL contracts', () => {
    EXPECTED_PROBES.forEach((probe, index) => {
      it(`checks exact required columns of ${probe.table}`, async () => {
        const { service, queryRaw } = createFixture();

        await service.assertReady();

        const call = queryRaw.mock.calls[index];

        expect(call).toBeDefined();
        expect(call).toHaveLength(1);

        const strings = call![0];

        expect(strings).toHaveLength(1);

        const actual = strings.join('').replace(/\s+/g, ' ').trim();

        const columns = probe.columns.map((column) => `"${column}"`).join(', ');

        const expected = `SELECT ${columns} FROM "${probe.table}" WHERE FALSE`;

        expect(actual).toBe(expected);
      });
    });
  });

  describe('fail-closed behavior', () => {
    EXPECTED_PROBES.forEach((probe, index) => {
      it(`rejects readiness when ${probe.table} fails`, async () => {
        const { service, queryRaw } = createFixture();

        for (let i = 0; i < index; i++) {
          queryRaw.mockResolvedValueOnce([]);
        }

        queryRaw.mockRejectedValueOnce(
          new Error('Sensitive underlying database error'),
        );

        await expect(service.assertReady()).rejects.toBeInstanceOf(
          AuthSchemaReadinessError,
        );

        expect(queryRaw).toHaveBeenCalledTimes(index + 1);
      });
    });
  });

  describe('error sanitization', () => {
    const failures: Array<{
      label: string;
      value: unknown;
    }> = [
      {
        label: 'database connection error',
        value: new Error(
          [
            'postgresql://',
            'fixture-user',
            ':',
            'fixture-only-password',
            '@',
            'database.invalid/fixture-db',
          ].join(''),
        ),
      },
      {
        label: 'missing relation error',
        value: {
          code: '42P01',
          message: 'Private relation information',
        },
      },
      {
        label: 'missing column error',
        value: {
          code: '42703',
          message: 'Private column information',
        },
      },
      {
        label: 'permission denied error',
        value: {
          code: '42501',
          message: 'Private database role information',
        },
      },
      {
        label: 'string rejection',
        value: 'Sensitive rejection string',
      },
      {
        label: 'null rejection',
        value: null,
      },
    ];

    for (const failure of failures) {
      it(`sanitizes ${failure.label}`, async () => {
        const { service, queryRaw } = createFixture();

        queryRaw.mockRejectedValueOnce(failure.value);

        const error: unknown = await service
          .assertReady()
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(AuthSchemaReadinessError);

        expect(error).toMatchObject({
          name: 'AuthSchemaReadinessError',
          message: 'Authentication database schema is not ready.',
        });

        expect(error).not.toHaveProperty('cause');
        expect(error).not.toHaveProperty('code');
        expect(error).not.toHaveProperty('meta');
        expect(error).not.toHaveProperty('driverAdapterError');

        expect(queryRaw).toHaveBeenCalledTimes(1);
      });
    }
  });

  it('waits for each probe before starting the next', async () => {
    const { service, queryRaw } = createFixture();

    let resolveFirst!: (value: unknown[]) => void;

    const firstProbe = new Promise<unknown[]>((resolve) => {
      resolveFirst = resolve;
    });

    queryRaw.mockReturnValueOnce(firstProbe);

    const readiness = service.assertReady();

    expect(queryRaw).toHaveBeenCalledTimes(1);

    await Promise.resolve();

    expect(queryRaw).toHaveBeenCalledTimes(1);

    resolveFirst([]);

    await expect(readiness).resolves.toBeUndefined();

    expect(queryRaw).toHaveBeenCalledTimes(EXPECTED_PROBES.length);
  });

  it('performs fresh probes on every readiness check', async () => {
    const { service, queryRaw } = createFixture();

    await service.assertReady();
    await service.assertReady();

    expect(queryRaw).toHaveBeenCalledTimes(EXPECTED_PROBES.length * 2);
  });

  it('can recover on a later check after an earlier failure', async () => {
    const { service, queryRaw } = createFixture();

    queryRaw.mockRejectedValueOnce(new Error('Temporary database failure'));

    await expect(service.assertReady()).rejects.toBeInstanceOf(
      AuthSchemaReadinessError,
    );

    await expect(service.assertReady()).resolves.toBeUndefined();

    expect(queryRaw).toHaveBeenCalledTimes(EXPECTED_PROBES.length + 1);
  });

  it('exposes a stable sanitized error contract', () => {
    const error = new AuthSchemaReadinessError();

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AuthSchemaReadinessError');
    expect(error.message).toBe('Authentication database schema is not ready.');
    expect(error).not.toHaveProperty('cause');
  });
});
