import {
  describe,
  expect,
  it,
  vi,
  beforeEach,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import type {
  LockedOperationFence,
} from './auth-operation-fencing.policy.js';

import type {
  RefreshCommitEvidence,
} from './auth-refresh-outcome.policy.js';

const mocks = vi.hoisted(() => ({
  boundary: vi.fn(),
}));

vi.mock(
  './auth-operation-mutation-boundary.policy.js',
  () => ({
    revalidateMutationBoundary: mocks.boundary,
  }),
);

import {
  assertRefreshCommitEvidence,
  commitLockedRefreshOutcome,
} from './auth-refresh-outcome.policy.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONTEXT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OPERATION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const CREATED = NOW.getTime() - 60000;
const EXPIRES = CREATED + 2592000000;

const fence: LockedOperationFence = {
  contextId: CONTEXT,
  operationId: OPERATION,
  kind: 'SESSION_REFRESH',
  revision: 4n,
  processingDeadlineAt: new Date(
    NOW.getTime() + 10000,
  ),
};

const evidence: RefreshCommitEvidence = {
  userId: USER,
  sessionId: SESSION,
  previousHash: 'a'.repeat(64),
  previousSlot: 'b'.repeat(64),
  previousGeneration: 2n,
  currentHash: 'c'.repeat(64),
  currentSlot: 'd'.repeat(64),
  currentGeneration: 3n,
  createdAtMs: CREATED,
  expiresAtMs: EXPIRES,
};

const committed = {
  id: OPERATION,
  committedAt: NOW,
};

const advanced = {
  revision: 5n,
  expiresAt: new Date(EXPIRES),
};

function fixture(
  first: unknown = [committed],
  second: unknown = [advanced],
) {
  const query = vi.fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return {
    tx,
    query,
    execute(
      proof = fence,
      outcome = evidence,
    ) {
      return commitLockedRefreshOutcome(
        tx, proof, outcome,
      );
    },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.boundary.mockResolvedValue(undefined);
});

describe('Refresh commitment evidence', () => {
  it('accepts valid refresh evidence', () => {
    expect(() => assertRefreshCommitEvidence(
      fence, evidence,
    )).not.toThrow();
  });

  it('accepts valid restore evidence', () => {
    expect(() => assertRefreshCommitEvidence(
      { ...fence, kind: 'SESSION_RESTORE' },
      evidence,
    )).not.toThrow();
  });

  it.each([
    { userId: 'invalid' },
    { sessionId: 'invalid' },
    { previousHash: 'invalid' },
    { currentHash: 'invalid' },
    { currentHash: evidence.previousHash },
    { previousSlot: 'invalid' },
    { currentSlot: 'invalid' },
    { currentSlot: evidence.previousSlot },
    { previousGeneration: -1n },
    { currentGeneration: 2n },
    { currentGeneration: 4n },
    { previousGeneration: 9223372036854775807n },
    { createdAtMs: NaN },
    { createdAtMs: -1 },
    { expiresAtMs: Infinity },
    { expiresAtMs: CREATED },
    { expiresAtMs: CREATED - 1 },
  ])('rejects invalid evidence %#', (patch) => {
    expect(() => assertRefreshCommitEvidence(
      fence,
      { ...evidence, ...patch },
    )).toThrow();
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_ENROLLMENT',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ] as const)('rejects unrelated kind %s', (kind) => {
    expect(() => assertRefreshCommitEvidence(
      { ...fence, kind },
      evidence,
    )).toThrow();
  });

  it.each([
    { contextId: 'invalid' },
    { operationId: 'invalid' },
    { revision: -1n },
    { revision: 9223372036854775807n },
    { processingDeadlineAt: new Date(NaN) },
  ])('rejects invalid fence %#', (patch) => {
    expect(() => assertRefreshCommitEvidence(
      { ...fence, ...patch },
      evidence,
    )).toThrow();
  });
});

describe('Atomic refresh outcome commitment', () => {
  it('commits outcome and advances revision', async () => {
    const f = fixture();

    await expect(f.execute()).resolves.toBe(5n);

    expect(mocks.boundary)
      .toHaveBeenCalledWith(f.tx, fence);

    expect(f.query).toHaveBeenCalledTimes(2);

    expect(
      mocks.boundary.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.query.mock.invocationCallOrder[0],
    );
  });

  it('supports coordinated restore', async () => {
    await expect(fixture().execute({
      ...fence,
      kind: 'SESSION_RESTORE',
    })).resolves.toBe(5n);
  });

  it('rejects invalid evidence before database access',
    async () => {
      const f = fixture();

      await expect(f.execute(fence, {
        ...evidence,
        currentGeneration: 8n,
      })).rejects.toBeDefined();

      expect(mocks.boundary).not.toHaveBeenCalled();
      expect(f.query).not.toHaveBeenCalled();
    },
  );

  it('rejects failed mutation boundary', async () => {
    const f = fixture();
    const failure = new Error('Boundary failure');

    mocks.boundary.mockRejectedValueOnce(failure);

    await expect(f.execute()).rejects.toBe(failure);
    expect(f.query).not.toHaveBeenCalled();
  });

  it.each([
    [],
    [committed, committed],
    [{ ...committed, id: SESSION }],
    [{ ...committed, committedAt: null }],
    [{ ...committed, committedAt: new Date(NaN) }],
    [{
      ...committed,
      committedAt: fence.processingDeadlineAt,
    }],
    [{
      ...committed,
      committedAt: new Date(EXPIRES),
    }],
  ].map((rows) => ({ rows })))('rejects unsuccessful commitment %#',
    async ({ rows }) => {
      const f = fixture(rows);

      await expect(f.execute())
        .rejects.toMatchObject({ status: 409 });

      expect(f.query).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [],
    [advanced, advanced],
    [{ ...advanced, revision: 4n }],
    [{ ...advanced, revision: 6n }],
    [{ ...advanced, expiresAt: null }],
    [{ ...advanced, expiresAt: new Date(NaN) }],
    [{
      ...advanced,
      expiresAt: new Date(EXPIRES + 1000),
    }],
    [{
      ...advanced,
      expiresAt: new Date(EXPIRES - 1000),
    }],
  ].map((rows) => ({ rows })))('rejects unsuccessful context advancement %#',
    async ({ rows }) => {
      const f = fixture([committed], rows);

      await expect(f.execute())
        .rejects.toMatchObject({ status: 409 });

      expect(f.query).toHaveBeenCalledTimes(2);
    },
  );

  it('propagates operation database failure', async () => {
    const f = fixture();
    const failure = new Error('Operation failure');

    f.query.mockReset()
      .mockRejectedValueOnce(failure);

    await expect(f.execute()).rejects.toBe(failure);
    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it('propagates context database failure', async () => {
    const f = fixture();
    const failure = new Error('Context failure');

    f.query.mockReset()
      .mockResolvedValueOnce([committed])
      .mockRejectedValueOnce(failure);

    await expect(f.execute()).rejects.toBe(failure);
    expect(f.query).toHaveBeenCalledTimes(2);
  });
});
