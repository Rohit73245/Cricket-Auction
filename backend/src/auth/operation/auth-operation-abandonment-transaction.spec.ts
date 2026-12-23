import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import type { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  AuthOperationPersistenceService,
} from './auth-operation-persistence.service.js';

describe('operation abandonment transaction', () => {
  const credentials = new BrowserContextCredentialService();
  const credential = credentials.generate();

  const contextId =
    '18000000-0000-4000-8000-000000000001';

  const operationId =
    '18000000-0000-4000-8000-000000000002';

  const newerId =
    '18000000-0000-4000-8000-000000000003';

  const createdAt = new Date('2026-12-14T00:00:00Z');
  const expiresAt = new Date('2026-12-15T00:00:00Z');
  const now = new Date('2026-12-14T12:00:00Z');

  const proof = {
    cookieSlot: credential.cookieSlot,
    credential: credential.credential,
    expectedRevision: 1n,
  };

  const context = {
    id: contextId,
    cookieSlot: credential.cookieSlot,
    credentialHash: credential.credentialHash,
    status: 'ACTIVE',
    revision: 1n,
    createdAt,
    expiresAt: new Date(
      createdAt.getTime() + 2592000000,
    ),
  };

  const operation = {
    id: operationId,
    contextId,
    kind: 'EMAIL_LOGIN',
    status: 'PREPARED',
    expectedContextRevision: 1n,
    createdAt,
    expiresAt,
    credentialConfirmedAt: null,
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
  };

  const tx = {
    authPreparationRequest: {
      findUnique: vi.fn(),
    },
    authOperation: {
      findUnique: vi.fn(),
    },
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
  };

  const prisma = {
    $transaction: vi.fn(),
  };

  const service = new AuthOperationPersistenceService(
    prisma as unknown as PrismaService,
    credentials,
  );

  beforeEach(() => {
    vi.resetAllMocks();

    tx.authPreparationRequest.findUnique
      .mockReset()
      .mockResolvedValue(null);

    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
    );

    tx.$executeRaw.mockResolvedValue(0);
  });

  function rows(
    operations: unknown[] = [operation],
    contextOverrides: Record<string, unknown> = {},
    finalClock = now,
  ) {
    tx.$queryRaw
      .mockResolvedValueOnce([
        { ...context, ...contextOverrides },
      ])
      .mockResolvedValueOnce([{ now }])
      .mockResolvedValueOnce(operations)
      .mockResolvedValueOnce([{ now: finalClock }]);
  }

  it('discovers an eligible preparation without mutation', async () => {
    rows();

    await expect(
      service.findAbandonablePreparation(proof),
    ).resolves.toEqual({
      operationId,
      kind: 'EMAIL_LOGIN',
      expiresAt,
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });


  const requestId =
    '18000000-0000-4000-8000-000000000004';

  const request = {
    contextId,
    requestId,
    contextRevision: 1n,
    kind: 'EMAIL_LOGIN',
    status: 'PREPARED',
    operationId,
    createdAt,
    cancelledAt: null,
  };

  function requestRows(
    stored: unknown = request,
    operations: unknown[] = [operation],
  ) {
    tx.authPreparationRequest.findUnique
      .mockResolvedValueOnce(stored);

    tx.$queryRaw
      .mockResolvedValueOnce([context])
      .mockResolvedValueOnce([{ now }])
      .mockResolvedValueOnce([{ now }])
      .mockResolvedValueOnce(operations)
      .mockResolvedValueOnce([{ now }]);
  }

  function requestStatus() {
    return service.durablePreparationStatus(
      proof,
      'EMAIL_LOGIN',
      requestId,
    );
  }

  it('isolates durable requests from legacy discovery', async () => {
    rows();

    tx.authPreparationRequest.findUnique
      .mockResolvedValueOnce(request);

    await expect(
      service.findAbandonablePreparation(proof),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it('reports an unrecorded request without mutation', async () => {
    requestRows(null);

    await expect(requestStatus()).resolves.toEqual({
      requestId,
      outcome: 'NOT_RECORDED',
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('reports an exact abandonable preparation', async () => {
    requestRows();

    const result = await requestStatus();

    expect(result).toEqual({
      requestId,
      outcome: 'ABANDONABLE',
      operationId,
      expiresAt,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(5);
  });

  it('reports a cancellation fence without an operation', async () => {
    requestRows({
      ...request,
      status: 'CANCELLED',
      operationId: null,
      cancelledAt: createdAt,
    });

    await expect(requestStatus()).resolves.toEqual({
      requestId,
      outcome: 'CANCELLED',
    });

    expect(tx.authOperation.findUnique)
      .not.toHaveBeenCalled();
  });

  it('verifies linked cancellation evidence', async () => {
    requestRows({
      ...request,
      status: 'CANCELLED',
      cancelledAt: now,
    });

    tx.authOperation.findUnique.mockResolvedValueOnce({
      ...operation,
      status: 'CANCELLED',
      resolvedAt: now,
    });

    await expect(requestStatus()).resolves.toEqual({
      requestId,
      outcome: 'CANCELLED',
    });
  });

  it.each([
    null,
    { ...operation, status: 'PREPARED', resolvedAt: now },
    {
      ...operation,
      status: 'CANCELLED',
      resolvedAt: null,
    },
    {
      ...operation,
      status: 'CANCELLED',
      resolvedAt: now,
      credentialConfirmedAt: now,
    },
    {
      ...operation,
      status: 'CANCELLED',
      resolvedAt: now,
      contextId: newerId,
    },
  ])('rejects inconsistent cancellation evidence %#', async (stored) => {
    requestRows({
      ...request,
      status: 'CANCELLED',
      cancelledAt: now,
    });

    tx.authOperation.findUnique
      .mockResolvedValueOnce(stored);

    await expect(requestStatus())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it.each([
    { contextId: newerId },
    { requestId: newerId },
    { contextRevision: 2n },
    { kind: 'GOOGLE_LOGIN' },
    { operationId: null },
    { operationId: newerId },
    { cancelledAt: now },
    { createdAt: new Date('invalid') },
    { createdAt: expiresAt },
    { status: 'CANCELLED', cancelledAt: null },
    { status: 'CANCELLED', cancelledAt: expiresAt },
  ])('rejects inconsistent request evidence %#', async (override) => {
    requestRows({ ...request, ...override });

    await expect(requestStatus())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it.each([
    { credentialConfirmedAt: now },
    { status: 'PROCESSING' },
    { hasLinkedMutation: true },
    { kind: 'GOOGLE_LOGIN' },
    { id: newerId },
    { expiresAt: now },
  ])('protects ineligible operations %#', async (override) => {
    requestRows(request, [{ ...operation, ...override }]);

    await expect(requestStatus())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it.each([null, '', 'invalid', 123])(
    'rejects malformed preparation request identifiers',
    async (id) => {
      await expect(service.durablePreparationStatus(
        proof,
        'EMAIL_LOGIN',
        id,
      )).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('rejects enrollment preparation discovery', async () => {
    await expect(service.durablePreparationStatus(
      proof,
      'GOOGLE_ENROLLMENT',
      requestId,
    )).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reports no unresolved operation without mutation', async () => {
    rows([]);

    await expect(
      service.findAbandonablePreparation(proof),
    ).resolves.toBeNull();
  });

  it('cancels only the exact eligible operation', async () => {
    rows();

    tx.$queryRaw.mockResolvedValueOnce([
      { id: operationId },
    ]);

    await expect(
      service.abandonPreparation(proof, operationId),
    ).resolves.toEqual({
      operationId,
      cancelled: true,
    });

    const sql = Array.from(
      tx.$queryRaw.mock.calls[4][0],
    ).join(' ');

    expect(sql).toContain("status = 'CANCELLED'");
    expect(sql).toContain('"credentialConfirmedAt" IS NULL');
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain("clock_timestamp()");
    expect(tx.$queryRaw.mock.calls[4]).toContain(operationId);
  });

  it('rejects legacy cancellation of a durable preparation', async () => {
    rows();

    tx.$queryRaw.mockResolvedValueOnce([
      { id: operationId },
    ]);

    tx.authPreparationRequest.findUnique
      .mockResolvedValueOnce({ operationId });

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(
      tx.authPreparationRequest.findUnique,
    ).toHaveBeenCalledExactlyOnceWith({
      where: { operationId },
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it('locks context before operation', async () => {
    rows();

    await service.findAbandonablePreparation(proof);

    const contextSql = Array.from(
      tx.$queryRaw.mock.calls[0][0],
    ).join(' ');

    const operationSql = Array.from(
      tx.$queryRaw.mock.calls[2][0],
    ).join(' ');

    expect(contextSql).toContain('FROM "AuthBrowserContext"');
    expect(contextSql).toContain('FOR UPDATE');

    expect(operationSql).toContain('FROM "AuthOperation"');
    expect(operationSql).toContain('FOR UPDATE OF o');
  });

  it('rejects a delayed cancellation targeting an older operation', async () => {
    rows([{ ...operation, id: newerId }]);

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it.each([
    { status: 'PROCESSING' },
    { status: 'ACCOUNT_COMMITTED' },
    { status: 'COMMITTED' },
    { status: 'RECOVERY_REQUIRED' },
    { credentialConfirmedAt: now },
    { hasLinkedMutation: true },
    { kind: 'GOOGLE_ENROLLMENT' },
    { contextId: newerId },
    { expectedContextRevision: 0n },
    { expiresAt: now },
    { resolvedAt: now },
    { sessionId: newerId },
  ])('rejects protected preparation case %#', async (override) => {
    rows([{ ...operation, ...override }]);

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it('rejects missing operation', async () => {
    rows([]);

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects multiple unresolved operations', async () => {
    rows([operation, { ...operation, id: newerId }]);

    await expect(
      service.findAbandonablePreparation(proof),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a mismatched context credential', async () => {
    rows([operation], {
      credentialHash: credentials.generate().credentialHash,
    });

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('rejects stale context revision', async () => {
    rows([operation], { revision: 2n });

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('rejects operation expiry after locking', async () => {
    rows([operation], {}, expiresAt);

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it.each([null, '', 'invalid', 123])(
    'rejects malformed operation identifier',
    async (id) => {
      await expect(
        service.abandonPreparation(proof, id),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    { result: [] },
    { result: [{ id: newerId }] },
    { result: [{ id: operationId }, { id: newerId }] },
  ])('rejects unexpected mutation result', async ({ result }) => {
    rows();

    tx.$queryRaw.mockResolvedValueOnce(result);

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not report cancellation after failed commit', async () => {
    rows();

    tx.$queryRaw.mockResolvedValueOnce([
      { id: operationId },
    ]);

    prisma.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => Promise<unknown>) => {
        await callback(tx);
        throw new Error('Synthetic commit failure');
      },
    );

    await expect(
      service.abandonPreparation(proof, operationId),
    ).rejects.toThrow('Synthetic commit failure');
  });
});
