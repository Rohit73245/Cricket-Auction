import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from './auth-operation-fencing.policy.js';

import {
  revalidateMutationBoundary,
} from './auth-operation-mutation-boundary.policy.js';

import {
  recordSessionCreationOutcome,
} from './auth-operation-session-outcome.policy.js';

import {
  advanceCommittedContextRevision,
} from './auth-operation-context-commit.policy.js';

import {
  completeLockedSessionCreation,
} from './auth-operation-session-transaction.policy.js';

vi.mock(
  './auth-operation-mutation-boundary.policy.js',
  () => ({
    revalidateMutationBoundary: vi.fn(),
  }),
);

vi.mock(
  './auth-operation-session-outcome.policy.js',
  () => ({
    recordSessionCreationOutcome: vi.fn(),
  }),
);

vi.mock(
  './auth-operation-context-commit.policy.js',
  () => ({
    advanceCommittedContextRevision: vi.fn(),
  }),
);

const boundary = vi.mocked(
  revalidateMutationBoundary,
);

const outcome = vi.mocked(
  recordSessionCreationOutcome,
);

const revision = vi.mocked(
  advanceCommittedContextRevision,
);

function fixture() {
  const fence: LockedOperationFence = {
    contextId:
      '18000000-0000-4000-8000-000000000001',
    operationId:
      '18000000-0000-4000-8000-000000000002',
    kind: 'EMAIL_LOGIN',
    revision: 1n,
    processingDeadlineAt:
      new Date('2026-12-14T12:00:00.000Z'),
  };

  const session = {
    userId:
      '18000000-0000-4000-8000-000000000003',
    sessionId:
      '18000000-0000-4000-8000-000000000004',
  };

  const tx = {} as Prisma.TransactionClient;

  const persist = vi.fn()
    .mockResolvedValue(session);

  return {
    fence,
    session,
    tx,
    persist,
  };
}

beforeEach(() => {
  vi.resetAllMocks();

  boundary.mockResolvedValue(undefined);
  outcome.mockResolvedValue(undefined);
  revision.mockResolvedValue(2n);
});

describe('Coordinated session transaction', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
  ] as const)(
    'completes a valid %s operation',
    async (kind) => {
      const f = fixture();

      const result =
        await completeLockedSessionCreation(
          f.tx,
          { ...f.fence, kind },
          f.persist,
        );

      expect(result).toEqual({
        session: f.session,
        contextRevision: 2n,
      });

      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it('uses the same transaction throughout', async () => {
    const f = fixture();

    await completeLockedSessionCreation(
      f.tx,
      f.fence,
      f.persist,
    );

    expect(boundary).toHaveBeenCalledWith(
      f.tx,
      f.fence,
    );

    expect(f.persist).toHaveBeenCalledWith(f.tx);

    expect(outcome).toHaveBeenCalledWith(
      f.tx,
      f.fence,
      f.session,
    );

    expect(revision).toHaveBeenCalledWith(
      f.tx,
      f.fence,
    );
  });

  it('enforces mutation and outcome ordering', async () => {
    const f = fixture();

    await completeLockedSessionCreation(
      f.tx,
      f.fence,
      f.persist,
    );

    const order = [
      boundary.mock.invocationCallOrder[0],
      f.persist.mock.invocationCallOrder[0],
      outcome.mock.invocationCallOrder[0],
      revision.mock.invocationCallOrder[0],
    ];

    expect(order).toEqual(
      [...order].sort((a, b) => a - b),
    );

    expect(new Set(order).size).toBe(4);
  });

  it('does not persist after a boundary failure', async () => {
    const f = fixture();

    boundary.mockRejectedValue(
      new Error('boundary failed'),
    );

    await expect(
      completeLockedSessionCreation(
        f.tx,
        f.fence,
        f.persist,
      ),
    ).rejects.toThrow('boundary failed');

    expect(f.persist).not.toHaveBeenCalled();
    expect(outcome).not.toHaveBeenCalled();
    expect(revision).not.toHaveBeenCalled();
  });

  it('propagates persistence failure without retry', async () => {
    const f = fixture();

    f.persist.mockRejectedValue(
      new Error('persistence failed'),
    );

    await expect(
      completeLockedSessionCreation(
        f.tx,
        f.fence,
        f.persist,
      ),
    ).rejects.toThrow('persistence failed');

    expect(f.persist).toHaveBeenCalledTimes(1);
    expect(outcome).not.toHaveBeenCalled();
    expect(revision).not.toHaveBeenCalled();
  });

  it('propagates outcome failure', async () => {
    const f = fixture();

    outcome.mockRejectedValue(
      new Error('outcome failed'),
    );

    await expect(
      completeLockedSessionCreation(
        f.tx,
        f.fence,
        f.persist,
      ),
    ).rejects.toThrow('outcome failed');

    expect(revision).not.toHaveBeenCalled();
  });

  it('propagates context commit failure', async () => {
    const f = fixture();

    revision.mockRejectedValue(
      new Error('context commit failed'),
    );

    await expect(
      completeLockedSessionCreation(
        f.tx,
        f.fence,
        f.persist,
      ),
    ).rejects.toThrow('context commit failed');

    expect(f.persist).toHaveBeenCalledTimes(1);
    expect(outcome).toHaveBeenCalledTimes(1);
    expect(revision).toHaveBeenCalledTimes(1);
  });

  it.each([
    0n,
    1n,
    3n,
  ])(
    'rejects unexpected committed revision %s',
    async (value) => {
      const f = fixture();

      revision.mockResolvedValue(value);

      await expect(
        completeLockedSessionCreation(
          f.tx,
          f.fence,
          f.persist,
        ),
      ).rejects.toThrow();
    },
  );

  it.each([
    'GOOGLE_CHALLENGE',
    'GOOGLE_ENROLLMENT',
    'SESSION_RESTORE',
    'SESSION_REFRESH',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ] as const)(
    'rejects unsupported operation %s',
    async (kind) => {
      const f = fixture();

      await expect(
        completeLockedSessionCreation(
          f.tx,
          { ...f.fence, kind },
          f.persist,
        ),
      ).rejects.toThrow();

      expect(boundary).not.toHaveBeenCalled();
      expect(f.persist).not.toHaveBeenCalled();
    },
  );

  it.each([
    -1n,
    9223372036854775807n,
  ])(
    'rejects invalid or exhausted revision %s',
    async (value) => {
      const f = fixture();

      await expect(
        completeLockedSessionCreation(
          f.tx,
          { ...f.fence, revision: value },
          f.persist,
        ),
      ).rejects.toThrow();

      expect(boundary).not.toHaveBeenCalled();
      expect(f.persist).not.toHaveBeenCalled();
    },
  );

  it.each([
    { result: null },
    { result: undefined },
    { result: {} },
    { result: { userId: 123 } },
  ])(
    'rejects malformed persistence result %#',
    async ({ result }) => {
      const f = fixture();

      f.persist.mockResolvedValue(result);

      await expect(
        completeLockedSessionCreation(
          f.tx,
          f.fence,
          f.persist,
        ),
      ).rejects.toThrow();

      expect(outcome).not.toHaveBeenCalled();
      expect(revision).not.toHaveBeenCalled();
    },
  );

  it('does not resolve before revision advancement', async () => {
    const f = fixture();

    let finish!: (value: bigint) => void;
    let entered!: () => void;

    const reachedRevision = new Promise<void>(
      (resolve) => {
        entered = resolve;
      },
    );

    revision.mockImplementationOnce(
      () => new Promise<bigint>((resolve) => {
        finish = resolve;
        entered();
      }),
    );

    let resolved = false;

    const pending = completeLockedSessionCreation(
      f.tx,
      f.fence,
      f.persist,
    ).then((result) => {
      resolved = true;
      return result;
    });

    await reachedRevision;

    expect(resolved).toBe(false);

    finish(2n);

    await expect(pending).resolves.toEqual({
      session: f.session,
      contextRevision: 2n,
    });

    expect(resolved).toBe(true);
  });
});
