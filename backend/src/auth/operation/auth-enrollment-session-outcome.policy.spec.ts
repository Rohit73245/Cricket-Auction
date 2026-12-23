import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedEnrollmentContinuationFence,
} from './auth-enrollment-continuation-fencing.policy.js';

import {
  assertEnrollmentSessionCreationOutcome,
  recordEnrollmentSessionCreationOutcome,
} from './auth-enrollment-session-outcome.policy.js';

function fixture() {
  const createdAt =
    new Date('2026-12-14T00:00:00.000Z');

  const now =
    new Date(createdAt.getTime() + 3600000);

  const expiresAt =
    new Date(createdAt.getTime() + 86400000);

  const deadline =
    new Date(now.getTime() + 5000);

  const fence: LockedEnrollmentContinuationFence = {
    contextId:
      '18000000-0000-4000-8000-000000000001',
    operationId:
      '18000000-0000-4000-8000-000000000002',
    kind: 'GOOGLE_ENROLLMENT',
    userId: '18000000-0000-4000-8000-000000000003',
    accountCommittedAt: new Date(now.getTime() - 1000),
    revision: 1n,
    processingDeadlineAt: deadline,
  };

  const outcome = {
    userId:
      '18000000-0000-4000-8000-000000000003',
    sessionId:
      '18000000-0000-4000-8000-000000000004',
  };

  const session = {
    id: outcome.sessionId,
    userId: outcome.userId,
    browserContextId: fence.contextId,
    creationOperationId: fence.operationId,
    isContextAuthoritative: true,
    refreshCookieSlot: 'a'.repeat(64),
    refreshGeneration: 0n,
    createdAt: now,
    expiresAt: new Date(
      now.getTime() + 2592000000,
    ),
    revokedAt: null,
    now,
  };

  const boundary = {
    contextId: fence.contextId,
    operationId: fence.operationId,
    contextStatus: 'ACTIVE',
    operationStatus: 'ACCOUNT_COMMITTED',
    userId: fence.userId,
    accountCommittedAt: fence.accountCommittedAt,
    sessionId: null,
    committedAt: null,
    acknowledgedAt: null,
    resolvedAt: null,
    kind: fence.kind,
    contextRevision: 1n,
    expectedContextRevision: 1n,
    contextCreatedAt: createdAt,
    contextExpiresAt: expiresAt,
    operationCreatedAt: createdAt,
    operationExpiresAt: expiresAt,
    credentialConfirmedAt: createdAt,
    processingDeadlineAt: null,
    now,
  };

  const query = vi.fn()
    .mockResolvedValueOnce([boundary])
    .mockResolvedValueOnce([session]);

  const updateMany = vi.fn()
    .mockResolvedValue({ count: 1 });

  const tx = {
    $queryRaw: query,
    authOperation: { updateMany },
  } as unknown as Prisma.TransactionClient;

  return {
    fence,
    outcome,
    session,
    boundary,
    now,
    deadline,
    query,
    updateMany,
    tx,
  };
}

describe('Session creation outcome recording', () => {
  it.each([
    'GOOGLE_ENROLLMENT',
  ] as const)(
    'accepts a valid session for %s',
    (kind) => {
      const f = fixture();

      expect(() => assertEnrollmentSessionCreationOutcome(
        { ...f.fence, kind },
        f.outcome,
        f.session,
      )).not.toThrow();
    },
  );

  it.each([
    'GOOGLE_CHALLENGE',
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'SESSION_RESTORE',
    'SESSION_REFRESH',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ] as const)(
    'rejects separately handled purpose %s',
    (kind) => {
      const f = fixture();

      expect(() => assertEnrollmentSessionCreationOutcome(
        { ...f.fence, kind },
        f.outcome,
        f.session,
      )).toThrow(ConflictException);
    },
  );

  it.each([
    { id: 'unrelated' },
    { userId: 'unrelated' },
    { browserContextId: 'unrelated' },
    { browserContextId: null },
    { creationOperationId: 'unrelated' },
    { creationOperationId: null },
    { isContextAuthoritative: false },
    { refreshCookieSlot: null },
    { refreshCookieSlot: 'invalid' },
    { refreshCookieSlot: 'A'.repeat(64) },
    { refreshGeneration: null },
    { refreshGeneration: -1n },
    { refreshGeneration: 1n },
  ])('rejects invalid session association', (override) => {
    const f = fixture();

    expect(() => assertEnrollmentSessionCreationOutcome(
      f.fence,
      f.outcome,
      {
        ...f.session,
        ...override,
      },
    )).toThrow(ConflictException);
  });

  it('rejects a revoked session', () => {
    const f = fixture();

    expect(() => assertEnrollmentSessionCreationOutcome(
      f.fence,
      f.outcome,
      {
        ...f.session,
        revokedAt: f.now,
      },
    )).toThrow(ConflictException);
  });

  it.each([
    'createdAt',
    'expiresAt',
    'now',
  ] as const)(
    'rejects invalid timestamp %s',
    (field) => {
      const f = fixture();

      expect(() => assertEnrollmentSessionCreationOutcome(
        f.fence,
        f.outcome,
        {
          ...f.session,
          [field]: new Date(NaN),
        },
      )).toThrow(ConflictException);
    },
  );

  it('rejects a future session creation time', () => {
    const f = fixture();

    expect(() => assertEnrollmentSessionCreationOutcome(
      f.fence,
      f.outcome,
      {
        ...f.session,
        createdAt: new Date(
          f.now.getTime() + 1,
        ),
      },
    )).toThrow(ConflictException);
  });

  it('rejects an expired session', () => {
    const f = fixture();

    expect(() => assertEnrollmentSessionCreationOutcome(
      f.fence,
      f.outcome,
      {
        ...f.session,
        expiresAt: f.now,
      },
    )).toThrow(ConflictException);
  });

  it.each([0, 1, 1000])(
    'rejects outcome at or after deadline %s',
    (offset) => {
      const f = fixture();

      expect(() => assertEnrollmentSessionCreationOutcome(
        f.fence,
        f.outcome,
        {
          ...f.session,
          now: new Date(
            f.deadline.getTime() + offset,
          ),
        },
      )).toThrow(ConflictException);
    },
  );

  it('records the committed session association', async () => {
    const f = fixture();

    await expect(
      recordEnrollmentSessionCreationOutcome(
        f.tx,
        f.fence,
        f.outcome,
      ),
    ).resolves.toBeUndefined();

    expect(f.query).toHaveBeenCalledTimes(2);

    expect(f.updateMany).toHaveBeenCalledTimes(1);

    expect(f.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: f.fence.operationId,
          contextId: f.fence.contextId,
          status: 'ACCOUNT_COMMITTED',
          expectedContextRevision: 1n,
          userId: f.fence.userId,
          accountCommittedAt: f.fence.accountCommittedAt,
          processingDeadlineAt: null,
          sessionId: null,
          committedAt: null,
        }),
        data: {
          status: 'COMMITTED',
          processingDeadlineAt: null,
          sessionId: f.outcome.sessionId,
          committedAt: f.now,
        },
      }),
    );

    const sessionSql = Array.from(
      f.query.mock.calls[1][0],
    ).join(' ');

    expect(sessionSql).toContain(
      'FROM "AuthSession"',
    );

    expect(sessionSql).toContain(
      'clock_timestamp()',
    );
  });

  it('rejects an expired mutation boundary first', async () => {
    const f = fixture();

    f.query.mockReset()
      .mockResolvedValueOnce([
        {
          ...f.boundary,
          now: f.deadline,
        },
      ]);

    await expect(
      recordEnrollmentSessionCreationOutcome(
        f.tx,
        f.fence,
        f.outcome,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a missing session', async () => {
    const f = fixture();

    f.query.mockReset()
      .mockResolvedValueOnce([f.boundary])
      .mockResolvedValueOnce([]);

    await expect(
      recordEnrollmentSessionCreationOutcome(
        f.tx,
        f.fence,
        f.outcome,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it('rejects ambiguous session results', async () => {
    const f = fixture();

    f.query.mockReset()
      .mockResolvedValueOnce([f.boundary])
      .mockResolvedValueOnce([
        f.session,
        f.session,
      ]);

    await expect(
      recordEnrollmentSessionCreationOutcome(
        f.tx,
        f.fence,
        f.outcome,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a session created by another operation', async () => {
    const f = fixture();

    f.query.mockReset()
      .mockResolvedValueOnce([f.boundary])
      .mockResolvedValueOnce([
        {
          ...f.session,
          creationOperationId: null,
        },
      ]);

    await expect(
      recordEnrollmentSessionCreationOutcome(
        f.tx,
        f.fence,
        f.outcome,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it.each([0, 2])(
    'rejects unexpected outcome update count %s',
    async (count) => {
      const f = fixture();

      f.updateMany.mockResolvedValue({ count });

      await expect(
        recordEnrollmentSessionCreationOutcome(
          f.tx,
          f.fence,
          f.outcome,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('propagates database failure without retry', async () => {
    const f = fixture();

    f.updateMany.mockRejectedValue(
      new Error('Synthetic outcome failure'),
    );

    await expect(
      recordEnrollmentSessionCreationOutcome(
        f.tx,
        f.fence,
        f.outcome,
      ),
    ).rejects.toThrow(
      'Synthetic outcome failure',
    );

    expect(f.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed identifiers before database access', async () => {
    const f = fixture();

    await expect(
      recordEnrollmentSessionCreationOutcome(
        f.tx,
        f.fence,
        {
          ...f.outcome,
          sessionId: 'invalid',
        },
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.query).not.toHaveBeenCalled();
    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a substituted committed account', () => {
    const f = fixture();

    expect(() => assertEnrollmentSessionCreationOutcome(
      f.fence,
      { ...f.outcome, userId: f.outcome.sessionId },
      f.session,
    )).toThrow(ConflictException);
  });

  it('rejects a session created before account commitment', () => {
    const f = fixture();

    expect(() => assertEnrollmentSessionCreationOutcome(
      f.fence,
      f.outcome,
      {
        ...f.session,
        createdAt: new Date(
          f.fence.accountCommittedAt.getTime() - 1,
        ),
      },
    )).toThrow(ConflictException);
  });

  it('rejects an invalid account commitment timestamp', () => {
    const f = fixture();

    expect(() => assertEnrollmentSessionCreationOutcome(
      { ...f.fence, accountCommittedAt: new Date(NaN) },
      f.outcome,
      f.session,
    )).toThrow(ConflictException);
  });
});
