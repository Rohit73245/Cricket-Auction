import { describe, expect, it, vi } from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  finalizeLockedEmailLoginFailure,
  type LockedFailureEvidence,
} from './auth-operation-failure-mutation.policy.js';

const operationId =
  '11111111-1111-4111-8111-111111111111';

const contextId =
  '22222222-2222-4222-8222-222222222222';

function evidence(
  overrides: Partial<LockedFailureEvidence> = {},
): LockedFailureEvidence {
  return {
    operationId,
    contextId,
    kind: 'EMAIL_LOGIN',
    status: 'PREPARED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 1n,
    requestedContextRevision: 1n,
    createdAt: new Date('2026-12-17T00:00:00Z'),
    expiresAt: new Date('2026-12-18T00:00:00Z'),
    credentialConfirmedAt:
      new Date('2026-12-17T00:01:00Z'),
    processingDeadlineAt: null,
    accountCommittedAt: null,
    committedAt: null,
    acknowledgedAt: null,
    resolvedAt: null,
    successorOperationId: null,
    userId: null,
    sessionId: null,
    hasLinkedMutation: false,
    now: new Date('2026-12-17T00:05:00Z'),
    ...overrides,
  };
}

function fixture() {
  const now = new Date('2026-12-17T00:05:01Z');

  const query = vi.fn(
    async (): Promise<Array<{ now: Date }>> =>
      [{ now }],
  );

  const update = vi.fn(
    async (_args: Prisma.AuthOperationUpdateManyArgs) =>
      ({ count: 1 }),
  );

  const tx = {
    $queryRaw: query,
    authOperation: {
      updateMany: update,
    },
  } as unknown as Prisma.TransactionClient;

  return { tx, query, update, now };
}

describe('Locked email login failure mutation', () => {
  it('writes only the intended terminal operation', async () => {
    const f = fixture();

    await finalizeLockedEmailLoginFailure(
      f.tx, evidence(),
    );

    expect(f.update).toHaveBeenCalledTimes(1);

    expect(f.update.mock.calls[0][0]).toMatchObject({
      where: {
        id: operationId,
        contextId,
        kind: 'EMAIL_LOGIN',
        status: 'PREPARED',
        expectedContextRevision: 1n,
        userId: null,
        sessionId: null,
        committedAt: null,
        accountCommittedAt: null,
        createdSession: { is: null },
        rotatedRefreshHistory: { is: null },
        googleChallenge: { is: null },
        consumedGoogleChallenge: { is: null },
        googleEnrollment: { is: null },
        predecessorOperation: { is: null },
        context: {
          is: {
            id: contextId,
            status: 'ACTIVE',
            revision: 1n,
            expiresAt: { gt: f.now },
          },
        },
      },
      data: {
        status: 'FAILED',
        resolvedAt: f.now,
        processingDeadlineAt: null,
        updatedAt: f.now,
      },
    });

    expect(f.update.mock.calls[0][0].data).toEqual({
      status: 'FAILED',
      resolvedAt: f.now,
      processingDeadlineAt: null,
      updatedAt: f.now,
    });
  });

  it('preserves the exact expired processing fence', async () => {
    const f = fixture();
    const deadline =
      new Date('2026-12-17T00:04:00Z');

    await finalizeLockedEmailLoginFailure(
      f.tx,
      evidence({
        status: 'PROCESSING',
        processingDeadlineAt: deadline,
      }),
    );

    expect(f.update.mock.calls[0][0].where)
      .toMatchObject({
        status: 'PROCESSING',
        processingDeadlineAt: deadline,
      });
  });

  const invalid: Array<
    [string, Partial<LockedFailureEvidence>]
  > = [
    ['invalid operation ID', {
      operationId: 'invalid',
    }],
    ['invalid context ID', {
      contextId: 'invalid',
    }],
    ['linked mutation', {
      hasLinkedMutation: true,
    }],
    ['committed session', {
      committedAt: new Date('2026-12-17T00:02:00Z'),
    }],
    ['active processing', {
      status: 'PROCESSING',
      processingDeadlineAt:
        new Date('2026-12-17T00:06:00Z'),
    }],
    ['stale revision', {
      currentContextRevision: 2n,
    }],
    ['Google enrollment', {
      kind: 'GOOGLE_ENROLLMENT',
    }],
    ['already finalized', {
      status: 'FAILED',
    }],
  ];

  for (const [name, overrides] of invalid) {
    it(`rejects ${name} before database mutation`, async () => {
      const f = fixture();

      await expect(
        finalizeLockedEmailLoginFailure(
          f.tx, evidence(overrides),
        ),
      ).rejects.toThrow();

      expect(f.query).not.toHaveBeenCalled();
      expect(f.update).not.toHaveBeenCalled();
    });
  }

  it('rejects a missing database clock', async () => {
    const f = fixture();
    f.query.mockResolvedValueOnce([]);

    await expect(
      finalizeLockedEmailLoginFailure(f.tx, evidence()),
    ).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects a backwards database clock', async () => {
    const f = fixture();

    f.query.mockResolvedValueOnce([{
      now: new Date('2026-12-17T00:04:59Z'),
    }]);

    await expect(
      finalizeLockedEmailLoginFailure(f.tx, evidence()),
    ).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  it('rejects expiry before the mutation', async () => {
    const f = fixture();

    f.query.mockResolvedValueOnce([{
      now: new Date('2026-12-18T00:00:00Z'),
    }]);

    await expect(
      finalizeLockedEmailLoginFailure(f.tx, evidence()),
    ).rejects.toThrow();

    expect(f.update).not.toHaveBeenCalled();
  });

  for (const count of [0, 2]) {
    it(`rejects an unexpected update count of ${count}`, async () => {
      const f = fixture();

      f.update.mockResolvedValueOnce({ count });

      await expect(
        finalizeLockedEmailLoginFailure(f.tx, evidence()),
      ).rejects.toThrow();
    });
  }

  it('propagates database failure to the transaction owner', async () => {
    const f = fixture();
    const failure = new Error('Database interrupted');

    f.update.mockRejectedValueOnce(failure);

    await expect(
      finalizeLockedEmailLoginFailure(f.tx, evidence()),
    ).rejects.toBe(failure);
  });
});
