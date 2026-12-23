import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { Prisma } from '../../../generated/prisma/client.js';

import type {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
} from './session-transaction.policy.js';

import {
  verifyLockedRevokedRefreshProof,
} from './coordinated-revoked-refresh-proof.policy.js';

import {
  lockExpiredLogoutEvidence,
} from './coordinated-expired-logout-lock.policy.js';

vi.mock('./session-transaction.policy.js', () => ({
  configureSessionTransaction: vi.fn(),
  lockSessionUser: vi.fn(),
  lockAuthSession: vi.fn(),
}));

vi.mock('./coordinated-revoked-refresh-proof.policy.js', () => ({
  verifyLockedRevokedRefreshProof: vi.fn(),
}));

const contextId = '10000000-0000-4000-8000-000000000001';
const operationId = '10000000-0000-4000-8000-000000000002';
const userId = '10000000-0000-4000-8000-000000000003';
const sessionId = '10000000-0000-4000-8000-000000000004';
const otherId = '10000000-0000-4000-8000-000000000005';

const contextSlot = 'a'.repeat(64);
const operationSlot = 'b'.repeat(64);
const refreshHash = 'c'.repeat(64);
const refreshSlot = 'd'.repeat(64);

const proof = {
  cookieSlot: contextSlot,
  credential: 'e'.repeat(43),
  expectedRevision: 4n,
};

const context = {
  id: contextId,
  cookieSlot: contextSlot,
  credentialHash: 'f'.repeat(64),
  status: 'ACTIVE',
  revision: 4n,
  createdAt: new Date('2030-01-01T00:00:00Z'),
  expiresAt: new Date('2030-01-30T00:00:00Z'),
  now: new Date('2030-01-03T00:00:00Z'),
};

const candidate = {
  operationId,
  contextId,
  operationSlot,
  kind: 'SESSION_LOGOUT',
  status: 'PREPARED',
  expectedContextRevision: 4n,
  createdAt: new Date('2030-01-01T01:00:00Z'),
  expiresAt: new Date('2030-01-02T01:00:00Z'),
  credentialConfirmedAt:
    new Date('2030-01-01T01:01:00Z'),
  processingDeadlineAt: null,
  accountCommittedAt: null,
  committedAt: null,
  acknowledgedAt: null,
  resolvedAt: null,
  userId: null,
  sessionId: null,
  successorOperationId: null,
  refreshOutcome: null,
  hasLinkedMutation: false,
  candidateUserId: userId,
  candidateSessionId: sessionId,
  candidateRevokedAt:
    new Date('2030-01-01T00:30:00Z'),
  candidateRefreshSlot: refreshSlot,
  databaseNow: context.now,
};

function fixture(
  first: unknown[] = [candidate],
  second: unknown[] = first,
  contexts: unknown[] = [context],
  operations: unknown[] = [{ id: operationId }],
) {
  const query = vi.fn()
    .mockResolvedValueOnce(contexts)
    .mockResolvedValueOnce(operations)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);

  const execute = vi.fn();

  const tx = {
    $queryRaw: query,
    $executeRaw: execute,
  } as unknown as Prisma.TransactionClient;

  const credentialMock = {
    isValidCookieSlot: vi.fn((x: unknown) =>
      typeof x === 'string' &&
      /^[a-f0-9]{64}$/.test(x)),
    isValidCredential: vi.fn(() => true),
    matchesCredential: vi.fn(() => true),
  };

  const credentials =
    credentialMock as unknown as BrowserContextCredentialService;

  return {
    tx,
    query,
    execute,
    credentialMock,
    run: (
      suppliedProof = proof,
      suppliedId = operationId,
      suppliedOperationSlot = operationSlot,
      suppliedHash = refreshHash,
      suppliedRefreshSlot = refreshSlot,
    ) => lockExpiredLogoutEvidence(
      tx,
      credentials,
      suppliedProof,
      suppliedId,
      suppliedOperationSlot,
      suppliedHash,
      suppliedRefreshSlot,
    ),
  };
}

describe('locked expired logout resolution evidence', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(lockSessionUser)
      .mockResolvedValue(true);

    vi.mocked(lockAuthSession)
      .mockResolvedValue(true);

    vi.mocked(verifyLockedRevokedRefreshProof)
      .mockResolvedValue(undefined);
  });

  it('verifies exact context, operation and retained refresh proof', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result.operationId).toBe(operationId);
    expect(result.context.revision).toBe(4n);
    expect(result.identity).toEqual({
      userId,
      sessionId,
    });

    expect(result.ownedRefreshCookieSlot)
      .toBe(refreshSlot);

    expect(result.session.revokedAt)
      .toEqual(candidate.candidateRevokedAt);

    expect(configureSessionTransaction)
      .toHaveBeenCalledWith(f.tx);

    expect(lockSessionUser)
      .toHaveBeenCalledWith(f.tx, userId);

    expect(lockAuthSession)
      .toHaveBeenCalledWith(f.tx, userId, sessionId);

    expect(verifyLockedRevokedRefreshProof)
      .toHaveBeenCalledExactlyOnceWith(
        f.tx,
        result.identity,
        result.context,
        result.session,
        4n,
        refreshHash,
        refreshSlot,
      );

    expect(f.query).toHaveBeenCalledTimes(4);
    expect(f.execute).not.toHaveBeenCalled();

    expect(result).not.toHaveProperty('credentialHash');
    expect(result).not.toHaveProperty('refreshHash');
  });

  it('locks context and operation before acquiring user and session locks', async () => {
    const f = fixture();

    await f.run();

    const orders = f.query.mock.invocationCallOrder;
    const userOrder =
      vi.mocked(lockSessionUser)
        .mock.invocationCallOrder[0];
    const sessionOrder =
      vi.mocked(lockAuthSession)
        .mock.invocationCallOrder[0];

    expect(orders[0]).toBeLessThan(orders[1]);
    expect(orders[1]).toBeLessThan(orders[2]);
    expect(orders[2]).toBeLessThan(userOrder);
    expect(userOrder).toBeLessThan(sessionOrder);
    expect(sessionOrder).toBeLessThan(orders[3]);
  });

  it('independently authenticates the context credential', async () => {
    const f = fixture();

    f.credentialMock.matchesCredential
      .mockReturnValue(false);

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(1);
    expect(lockSessionUser).not.toHaveBeenCalled();
  });

  it.each([
    { ...context, revision: 5n },
    { ...context, status: 'REVOKED' },
    { ...context, expiresAt: context.now },
    { ...context, cookieSlot: refreshSlot },
  ])('rejects ineligible browser context %#', async (row) => {
    const f = fixture(
      [candidate],
      [candidate],
      [row],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockSessionUser).not.toHaveBeenCalled();
  });

  it('rejects missing context', async () => {
    const f = fixture(
      [candidate],
      [candidate],
      [],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a different locked operation', async () => {
    const f = fixture(
      [candidate],
      [candidate],
      [context],
      [{ id: otherId }],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(lockSessionUser).not.toHaveBeenCalled();
  });

  it('rejects missing locked operation', async () => {
    const f = fixture(
      [candidate],
      [candidate],
      [context],
      [],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it.each([
    { name: 'missing', rows: [] },
    {
      name: 'ambiguous',
      rows: [candidate, candidate],
    },
    {
      name: 'wrong operation',
      rows: [{ ...candidate, operationId: otherId }],
    },
    {
      name: 'wrong context',
      rows: [{ ...candidate, contextId: otherId }],
    },
    {
      name: 'wrong operation slot',
      rows: [{ ...candidate, operationSlot: contextSlot }],
    },
    {
      name: 'wrong refresh slot',
      rows: [{
        ...candidate,
        candidateRefreshSlot: contextSlot,
      }],
    },
    {
      name: 'active session',
      rows: [{ ...candidate, candidateRevokedAt: null }],
    },
    {
      name: 'future revocation',
      rows: [{
        ...candidate,
        candidateRevokedAt:
          new Date('2030-01-04T00:00:00Z'),
      }],
    },
    {
      name: 'unexpired operation',
      rows: [{
        ...candidate,
        databaseNow: new Date('2030-01-01T02:00:00Z'),
      }],
    },
    {
      name: 'unconfirmed operation',
      rows: [{
        ...candidate,
        credentialConfirmedAt: null,
      }],
    },
    {
      name: 'linked mutation',
      rows: [{
        ...candidate,
        hasLinkedMutation: true,
      }],
    },
    {
      name: 'existing commit',
      rows: [{
        ...candidate,
        committedAt: candidate.databaseNow,
      }],
    },
  ])('rejects $name evidence', async ({ rows }) => {
    const f = fixture(rows);

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockSessionUser).not.toHaveBeenCalled();

    expect(verifyLockedRevokedRefreshProof)
      .not.toHaveBeenCalled();

    expect(f.execute).not.toHaveBeenCalled();
  });

  it('rejects a failed user lock', async () => {
    const f = fixture();

    vi.mocked(lockSessionUser)
      .mockResolvedValue(false);

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockAuthSession).not.toHaveBeenCalled();
  });

  it('rejects a failed session lock', async () => {
    const f = fixture();

    vi.mocked(lockAuthSession)
      .mockResolvedValue(false);

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(verifyLockedRevokedRefreshProof)
      .not.toHaveBeenCalled();
  });

  it('rejects evidence disappearing after locks', async () => {
    const f = fixture([candidate], []);

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(4);

    expect(verifyLockedRevokedRefreshProof)
      .not.toHaveBeenCalled();
  });

  it('rejects a newer session identity after locks', async () => {
    const f = fixture(
      [candidate],
      [{
        ...candidate,
        candidateSessionId: otherId,
      }],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(verifyLockedRevokedRefreshProof)
      .not.toHaveBeenCalled();
  });

  it('rejects a changed original revocation timestamp', async () => {
    const f = fixture(
      [candidate],
      [{
        ...candidate,
        candidateRevokedAt:
          new Date('2030-01-01T00:40:00Z'),
      }],
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('preserves rejection by the existing refresh proof policy', async () => {
    const f = fixture();

    vi.mocked(verifyLockedRevokedRefreshProof)
      .mockRejectedValue(new UnauthorizedException());

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.execute).not.toHaveBeenCalled();
  });

  it('rejects malformed refresh evidence before queries', async () => {
    const f = fixture();

    await expect(
      f.run(proof, operationId, operationSlot, 'invalid'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).not.toHaveBeenCalled();
  });

  it('parameterizes all credential-bound identifiers', async () => {
    const f = fixture();

    await f.run();

    const query = f.query.mock.calls[2];

    expect(query).toEqual(expect.arrayContaining([
      operationId,
      operationSlot,
      contextId,
      4n,
      refreshHash,
      refreshSlot,
    ]));

    expect(f.query.mock.calls[3]).toEqual(query);
  });
});
