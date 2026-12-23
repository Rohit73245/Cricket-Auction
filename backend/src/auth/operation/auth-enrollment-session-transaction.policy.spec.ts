import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictException } from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedEnrollmentContinuationFence,
} from './auth-enrollment-continuation-fencing.policy.js';

import {
  completeLockedEnrollmentSessionCreation,
} from './auth-enrollment-session-transaction.policy.js';

const mocks = vi.hoisted(() => ({
  boundary: vi.fn(),
  outcome: vi.fn(),
  context: vi.fn(),
}));

vi.mock(
  './auth-enrollment-continuation-boundary.policy.js',
  () => ({
    revalidateEnrollmentContinuationBoundary: mocks.boundary,
  }),
);

vi.mock(
  './auth-enrollment-session-outcome.policy.js',
  () => ({
    recordEnrollmentSessionCreationOutcome: mocks.outcome,
  }),
);

vi.mock(
  './auth-enrollment-context-commit.policy.js',
  () => ({
    advanceCommittedEnrollmentContextRevision: mocks.context,
  }),
);

describe('Coordinated enrollment session transaction', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    mocks.boundary.mockResolvedValue(undefined);
    mocks.outcome.mockResolvedValue(undefined);
    mocks.context.mockResolvedValue(1n);
  });

  function fixture() {
    const fence: LockedEnrollmentContinuationFence = {
      contextId: '18000000-0000-4000-8000-000000000001',
      operationId: '18000000-0000-4000-8000-000000000002',
      userId: '18000000-0000-4000-8000-000000000003',
      kind: 'GOOGLE_ENROLLMENT',
      revision: 0n,
      accountCommittedAt:
        new Date('2026-12-14T06:00:00.000Z'),
      processingDeadlineAt:
        new Date('2026-12-14T06:00:10.000Z'),
    };

    const session = {
      userId: fence.userId,
      sessionId: '18000000-0000-4000-8000-000000000004',
    };

    const tx = {} as Prisma.TransactionClient;
    const persist = vi.fn().mockResolvedValue(session);

    const execute = () =>
      completeLockedEnrollmentSessionCreation(
        tx,
        fence,
        persist,
      );

    return { fence, session, tx, persist, execute };
  }

  it('commits the exact session and next revision', async () => {
    const f = fixture();

    const result = await f.execute();

    expect(result).toEqual({
      session: f.session,
      contextRevision: 1n,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(mocks.boundary).toHaveBeenCalledWith(
      f.tx, f.fence,
    );

    expect(f.persist).toHaveBeenCalledWith(f.tx);

    expect(mocks.outcome).toHaveBeenCalledWith(
      f.tx, f.fence, f.session,
    );

    expect(mocks.context).toHaveBeenCalledWith(
      f.tx, f.fence,
    );
  });

  it('enforces transaction execution order', async () => {
    const f = fixture();

    await f.execute();

    const order = [
      mocks.boundary.mock.invocationCallOrder[0],
      f.persist.mock.invocationCallOrder[0],
      mocks.outcome.mock.invocationCallOrder[0],
      mocks.context.mock.invocationCallOrder[0],
    ];

    expect(order).toEqual(
      [...order].sort((a, b) => a - b),
    );
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_CHALLENGE',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ] as const)('rejects unrelated purpose %s', async (kind) => {
    const f = fixture();

    await expect(
      completeLockedEnrollmentSessionCreation(
        f.tx,
        { ...f.fence, kind },
        f.persist,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(mocks.boundary).not.toHaveBeenCalled();
    expect(f.persist).not.toHaveBeenCalled();
  });

  it('rejects an invalid revision before persistence', async () => {
    const f = fixture();

    await expect(
      completeLockedEnrollmentSessionCreation(
        f.tx,
        { ...f.fence, revision: -1n },
        f.persist,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.persist).not.toHaveBeenCalled();
  });

  it('stops when the continuation boundary fails', async () => {
    const f = fixture();

    mocks.boundary.mockRejectedValue(
      new ConflictException(),
    );

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(f.persist).not.toHaveBeenCalled();
    expect(mocks.outcome).not.toHaveBeenCalled();
    expect(mocks.context).not.toHaveBeenCalled();
  });

  it('propagates persistence failure without retry', async () => {
    const f = fixture();
    const error = new Error('Synthetic persistence failure');

    f.persist.mockRejectedValue(error);

    await expect(f.execute()).rejects.toBe(error);

    expect(f.persist).toHaveBeenCalledTimes(1);
    expect(mocks.outcome).not.toHaveBeenCalled();
    expect(mocks.context).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    {},
    { userId: 123, sessionId: 'invalid' },
    { userId: 'unrelated', sessionId: 'invalid' },
  ])('rejects invalid persisted session %j', async (value) => {
    const f = fixture();

    f.persist.mockResolvedValue(value);

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(mocks.outcome).not.toHaveBeenCalled();
    expect(mocks.context).not.toHaveBeenCalled();
  });

  it('rejects substitution of the committed account', async () => {
    const f = fixture();

    f.persist.mockResolvedValue({
      ...f.session,
      userId: f.session.sessionId,
    });

    await expect(f.execute()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(mocks.outcome).not.toHaveBeenCalled();
  });

  it('propagates outcome failure', async () => {
    const f = fixture();
    const error = new Error('Synthetic outcome failure');

    mocks.outcome.mockRejectedValue(error);

    await expect(f.execute()).rejects.toBe(error);

    expect(mocks.context).not.toHaveBeenCalled();
  });

  it('propagates context commitment failure', async () => {
    const f = fixture();
    const error = new Error('Synthetic context failure');

    mocks.context.mockRejectedValue(error);

    await expect(f.execute()).rejects.toBe(error);
  });

  it.each([0n, 2n, -1n])(
    'rejects an unexpected committed revision %s',
    async (revision) => {
      const f = fixture();

      mocks.context.mockResolvedValue(revision);

      await expect(f.execute()).rejects.toBeInstanceOf(
        ConflictException,
      );
    },
  );
});
