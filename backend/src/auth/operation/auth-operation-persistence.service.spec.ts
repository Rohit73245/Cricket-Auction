import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConflictException, UnauthorizedException } from '@nestjs/common';

import type { PrismaService } from '../../prisma.service.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import { AuthOperationPersistenceService } from './auth-operation-persistence.service.js';

describe('AuthOperationPersistenceService', () => {
  const credentials = new BrowserContextCredentialService();

  const contextCredential = credentials.generate();

  const recovery = credentials.generate();

  const contextId = '18000000-0000-4000-8000-000000000001';

  const operationId = '18000000-0000-4000-8000-000000000002';

  const createdAt = new Date('2026-12-14T00:00:00Z');

  const now = new Date('2026-12-14T12:00:00Z');

  const expiresAt = new Date('2026-12-15T00:00:00Z');

  const proof = {
    cookieSlot: contextCredential.cookieSlot,
    credential: contextCredential.credential,
    expectedRevision: 1n,
  };

  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    authPreparationRequest: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    authOperation: {
      count: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
  };

  const prisma = {
    $transaction: vi.fn(),
  };

  const service = new AuthOperationPersistenceService(
    prisma as unknown as PrismaService,
    credentials,
  );

  function context(overrides: Record<string, unknown> = {}) {
    return {
      id: contextId,
      cookieSlot: proof.cookieSlot,
      credentialHash: contextCredential.credentialHash,
      status: 'ACTIVE',
      revision: 1n,
      createdAt,
      expiresAt,
      ...overrides,
    };
  }

  function operation(overrides: Record<string, unknown> = {}) {
    return {
      id: operationId,
      contextId,
      kind: 'EMAIL_LOGIN',
      status: 'PREPARED',
      recoveryTokenHash: recovery.credentialHash,
      recoveryCookieSlot: recovery.cookieSlot,
      expectedContextRevision: 1n,
      createdAt,
      expiresAt,
      credentialConfirmedAt: null,
      ...overrides,
    };
  }

  function prepareRows(overrides: Record<string, unknown> = {}) {
    tx.$queryRaw
      .mockResolvedValueOnce([context(overrides)])
      .mockResolvedValueOnce([{ now }])
      .mockResolvedValueOnce([{ now }]);
  }

  function confirmationRows(overrides: Record<string, unknown> = {}) {
    tx.$queryRaw
      .mockResolvedValueOnce([context()])
      .mockResolvedValueOnce([{ now }])
      .mockResolvedValueOnce([operation(overrides)])
      .mockResolvedValueOnce([{ now }]);
  }

  function prepare() {
    return service.prepare(proof, 'EMAIL_LOGIN');
  }

  function confirm() {
    return service.confirmCredential(
      proof,
      recovery.cookieSlot,
      recovery.credential,
      'EMAIL_LOGIN',
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();

    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    );

    tx.$executeRaw.mockResolvedValue(0);

    tx.authPreparationRequest.findUnique.mockResolvedValue(null);

    tx.authPreparationRequest.create.mockResolvedValue({});

    tx.authOperation.count.mockResolvedValue(0);

    tx.authOperation.create.mockImplementation(async (input) => ({
      id: operationId,
      kind: input.data.kind,
      recoveryCookieSlot: input.data.recoveryCookieSlot,
      expiresAt: input.data.expiresAt,
    }));

    tx.authOperation.updateMany.mockResolvedValue({ count: 1 });
  });

  it('prepares a context-bound operation', async () => {
    prepareRows();

    const result = await prepare();

    expect(result.id).toBe(operationId);
    expect(result.kind).toBe('EMAIL_LOGIN');

    expect(result.expiresAt).toEqual(new Date(now.getTime() + 86400000));

    const input = tx.authOperation.create.mock.calls[0][0];

    expect(input.data.contextId).toBe(contextId);
    expect(input.data.status).toBe('PREPARED');
    expect(input.data.expectedContextRevision).toBe(1n);

    expect(input.data.recoveryTokenHash).toBe(
      credentials.hashCredential(result.recoveryCredential),
    );

    expect(input.data).not.toHaveProperty('recoveryCredential');
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_RESTORE',
    'SESSION_REFRESH',
    'SESSION_LOGOUT',
  ])('prepares supported kind %s', async (kind) => {
    prepareRows();

    const result = await service.prepare(proof, kind);

    expect(result.kind).toBe(kind);
  });

  it.each(['PASSWORD_RESET', 'SESSION_RECOVERY', 'UNKNOWN', null, undefined])(
    'rejects unsupported kind %s',
    async (kind) => {
      await expect(service.prepare(proof, kind)).rejects.toBeInstanceOf(
        ConflictException,
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    { cookieSlot: 'invalid' },
    { credential: 'invalid' },
    { expectedRevision: -1n },
    { expectedRevision: 1 },
  ])('rejects malformed context proof', async (override) => {
    await expect(
      service.prepare({ ...proof, ...override }, 'EMAIL_LOGIN'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a mismatched context credential', async () => {
    prepareRows({
      credentialHash: recovery.credentialHash,
    });

    await expect(prepare()).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each(['PREPARED', 'SUPERSEDED', 'EXPIRED', 'REVOKED'])(
    'rejects inactive context %s',
    async (status) => {
      prepareRows({ status });

      await expect(prepare()).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('rejects a stale revision', async () => {
    prepareRows({ revision: 2n });

    await expect(prepare()).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an expired context', async () => {
    prepareRows({ expiresAt: now });

    await expect(prepare()).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an unresolved operation', async () => {
    prepareRows();

    tx.authOperation.count.mockResolvedValueOnce(1);

    await expect(prepare()).rejects.toBeInstanceOf(ConflictException);

    expect(tx.authOperation.create).not.toHaveBeenCalled();
  });

  it('rechecks context expiry before insertion', async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([context()])
      .mockResolvedValueOnce([{ now }])
      .mockResolvedValueOnce([{ now: expiresAt }]);

    await expect(prepare()).rejects.toBeInstanceOf(ConflictException);

    expect(tx.authOperation.create).not.toHaveBeenCalled();
  });

  it('confirms possession without starting mutation', async () => {
    confirmationRows();

    await expect(confirm()).resolves.toEqual({
      id: operationId,
      confirmed: true,
    });

    const input = tx.authOperation.updateMany.mock.calls[0][0];

    expect(input.data).toEqual({
      credentialConfirmedAt: now,
    });

    expect(input.where.status).toBe('PREPARED');

    expect(input.where.expectedContextRevision).toBe(1n);
  });

  it('locks context before operation', async () => {
    confirmationRows();

    await confirm();

    const contextSql = Array.from(tx.$queryRaw.mock.calls[0][0]).join(' ');

    const operationSql = Array.from(tx.$queryRaw.mock.calls[2][0]).join(' ');

    expect(contextSql).toContain('FROM "AuthBrowserContext"');

    expect(operationSql).toContain('FROM "AuthOperation"');

    expect(contextSql).toContain('FOR UPDATE');
    expect(operationSql).toContain('FOR UPDATE');
  });

  it.each([
    { contextId: operationId },
    { kind: 'GOOGLE_LOGIN' },
    { recoveryCookieSlot: 'a'.repeat(64) },
    {
      recoveryTokenHash: contextCredential.credentialHash,
    },
  ])('rejects mismatched operation binding', async (override) => {
    confirmationRows(override);

    await expect(confirm()).rejects.toBeInstanceOf(UnauthorizedException);

    expect(tx.authOperation.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    'PROCESSING',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'ACKNOWLEDGED',
    'FAILED',
    'CANCELLED',
    'RECOVERY_REQUIRED',
    'RECOVERED',
  ])('rejects operation status %s', async (status) => {
    confirmationRows({ status });

    await expect(confirm()).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an obsolete operation revision', async () => {
    confirmationRows({
      expectedContextRevision: 0n,
    });

    await expect(confirm()).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an expired recovery credential', async () => {
    confirmationRows({
      createdAt: new Date(now.getTime() - 86400000),
      expiresAt: now,
    });

    await expect(confirm()).rejects.toBeInstanceOf(ConflictException);
  });

  it('allows eligible confirmation repetition', async () => {
    confirmationRows({
      credentialConfirmedAt: createdAt,
    });

    await expect(confirm()).resolves.toEqual({
      id: operationId,
      confirmed: true,
    });

    expect(tx.authOperation.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    new Date(NaN),
    new Date(createdAt.getTime() - 1),
    new Date(now.getTime() + 1),
    expiresAt,
  ])('rejects invalid stored confirmation time', async (timestamp) => {
    confirmationRows({
      credentialConfirmedAt: timestamp,
    });

    await expect(confirm()).rejects.toBeInstanceOf(ConflictException);
  });

  it.each([0, 2])('rejects unexpected update count %s', async (count) => {
    confirmationRows();

    tx.authOperation.updateMany.mockResolvedValueOnce({ count });

    await expect(confirm()).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not return credentials after failed commit', async () => {
    prepareRows();

    prisma.$transaction.mockImplementationOnce(
      async (callback: (client: typeof tx) => Promise<unknown>) => {
        await callback(tx);
        throw new Error('Synthetic commit failure');
      },
    );

    await expect(prepare()).rejects.toThrow('Synthetic commit failure');
  });

  describe('durable preparation requests', () => {
    const requestId = '18000000-0000-4000-8000-000000000010';

    function prepareDurable() {
      return service.prepareDurable(proof, 'EMAIL_LOGIN', requestId);
    }

    it('atomically binds the request to the new operation', async () => {
      prepareRows();

      const result = await prepareDurable();

      expect(result.id).toBe(operationId);

      expect(tx.authPreparationRequest.findUnique).toHaveBeenCalledWith({
        where: {
          contextId_requestId: {
            contextId,
            requestId,
          },
        },
        select: {
          requestId: true,
        },
      });

      expect(tx.authPreparationRequest.create).toHaveBeenCalledWith({
        data: {
          contextId,
          requestId,
          contextRevision: 1n,
          kind: 'EMAIL_LOGIN',
          status: 'PREPARED',
          operationId,
          createdAt: now,
        },
      });

      expect(tx.authOperation.create.mock.invocationCallOrder[0]).toBeLessThan(
        tx.authPreparationRequest.create.mock.invocationCallOrder[0],
      );

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it.each([
      'EMAIL_LOGIN',
      'GOOGLE_CHALLENGE',
      'GOOGLE_LOGIN',
      'SESSION_REFRESH',
      'SESSION_RESTORE',
      'SESSION_LOGOUT',
    ])('supports durable kind %s', async (kind) => {
      prepareRows();

      await service.prepareDurable(proof, kind, requestId);

      expect(tx.authPreparationRequest.create.mock.calls[0][0].data.kind).toBe(
        kind,
      );
    });

    it.each([
      'GOOGLE_ENROLLMENT',
      'PASSWORD_RESET',
      'SESSION_RECOVERY',
      'UNKNOWN',
      null,
    ])('rejects unsupported durable kind %s', async (kind) => {
      await expect(
        service.prepareDurable(proof, kind, requestId),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      null,
      undefined,
      '',
      'invalid',
      123,
      '18000000-0000-1000-8000-000000000010',
      '18000000-0000-4000-7000-000000000010',
      '18000000-0000-4000-8000-00000000000A',
    ])('rejects malformed request identifier %#', async (id) => {
      await expect(
        service.prepareDurable(proof, 'EMAIL_LOGIN', id),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each(['PREPARED', 'CANCELLED'])(
      'rejects an existing %s request without issuing credentials',
      async (status) => {
        prepareRows();

        tx.authPreparationRequest.findUnique.mockResolvedValueOnce({
          requestId,
          status,
        });

        await expect(prepareDurable()).rejects.toBeInstanceOf(
          ConflictException,
        );

        expect(tx.authOperation.create).not.toHaveBeenCalled();

        expect(tx.authPreparationRequest.create).not.toHaveBeenCalled();
      },
    );

    it('rejects an unresolved operation', async () => {
      prepareRows();

      tx.authOperation.count.mockResolvedValueOnce(1);

      await expect(prepareDurable()).rejects.toBeInstanceOf(ConflictException);

      expect(tx.authOperation.create).not.toHaveBeenCalled();

      expect(tx.authPreparationRequest.create).not.toHaveBeenCalled();
    });

    it('does not return credentials if request registration fails', async () => {
      prepareRows();

      tx.authPreparationRequest.create.mockRejectedValueOnce(
        new Error('Synthetic registration failure'),
      );

      await expect(prepareDurable()).rejects.toThrow(
        'Synthetic registration failure',
      );
    });

    it('does not return credentials if transaction commit fails', async () => {
      prepareRows();

      prisma.$transaction.mockImplementationOnce(
        async (callback: (client: typeof tx) => Promise<unknown>) => {
          await callback(tx);
          throw new Error('Synthetic durable commit failure');
        },
      );

      await expect(prepareDurable()).rejects.toThrow(
        'Synthetic durable commit failure',
      );
    });

    describe('durable logout preparation security', () => {
      function prepareLogout() {
        return service.prepareDurable(proof, 'SESSION_LOGOUT', requestId);
      }

      it('atomically binds logout to the exact context and request', async () => {
        prepareRows();

        const result = await prepareLogout();

        expect(result.id).toBe(operationId);
        expect(result.kind).toBe('SESSION_LOGOUT');
        expect(result.expiresAt).toEqual(new Date(now.getTime() + 86400000));

        const input = tx.authOperation.create.mock.calls[0][0];

        expect(input.data).toMatchObject({
          contextId,
          kind: 'SESSION_LOGOUT',
          status: 'PREPARED',
          expectedContextRevision: 1n,
        });

        expect(input.data.recoveryTokenHash).toBe(
          credentials.hashCredential(result.recoveryCredential),
        );

        expect(input.data).not.toHaveProperty('recoveryCredential');

        expect(tx.authPreparationRequest.create).toHaveBeenCalledWith({
          data: {
            contextId,
            requestId,
            contextRevision: 1n,
            kind: 'SESSION_LOGOUT',
            status: 'PREPARED',
            operationId,
            createdAt: now,
          },
        });

        expect(
          tx.authOperation.create.mock.invocationCallOrder[0],
        ).toBeLessThan(
          tx.authPreparationRequest.create.mock.invocationCallOrder[0],
        );

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      });

      it.each(['PREPARED', 'CANCELLED'])(
        'rejects repeated logout request with status %s',
        async (status) => {
          prepareRows();

          tx.authPreparationRequest.findUnique.mockResolvedValueOnce({
            requestId,
            status,
          });

          await expect(prepareLogout()).rejects.toBeInstanceOf(
            ConflictException,
          );

          expect(tx.authOperation.create).not.toHaveBeenCalled();

          expect(tx.authPreparationRequest.create).not.toHaveBeenCalled();
        },
      );

      it('rejects stale context revision', async () => {
        prepareRows({ revision: 2n });

        await expect(prepareLogout()).rejects.toBeInstanceOf(ConflictException);

        expect(tx.authPreparationRequest.findUnique).not.toHaveBeenCalled();

        expect(tx.authOperation.create).not.toHaveBeenCalled();
      });

      it('rejects unrelated context credentials', async () => {
        prepareRows({
          credentialHash: recovery.credentialHash,
        });

        await expect(prepareLogout()).rejects.toBeInstanceOf(
          UnauthorizedException,
        );

        expect(tx.authPreparationRequest.findUnique).not.toHaveBeenCalled();

        expect(tx.authOperation.create).not.toHaveBeenCalled();
      });

      it('rejects an expired context', async () => {
        prepareRows({ expiresAt: now });

        await expect(prepareLogout()).rejects.toBeInstanceOf(ConflictException);

        expect(tx.authOperation.create).not.toHaveBeenCalled();
      });

      it('rejects a competing unresolved operation', async () => {
        prepareRows();

        tx.authOperation.count.mockResolvedValueOnce(1);

        await expect(prepareLogout()).rejects.toBeInstanceOf(ConflictException);

        expect(tx.authOperation.create).not.toHaveBeenCalled();

        expect(tx.authPreparationRequest.create).not.toHaveBeenCalled();
      });

      it('does not return credentials after registration failure', async () => {
        prepareRows();

        tx.authPreparationRequest.create.mockRejectedValueOnce(
          new Error('Synthetic logout registration failure'),
        );

        await expect(prepareLogout()).rejects.toThrow(
          'Synthetic logout registration failure',
        );
      });

      it('does not return credentials after failed commit', async () => {
        prepareRows();

        prisma.$transaction.mockImplementationOnce(
          async (callback: (client: typeof tx) => Promise<unknown>) => {
            await callback(tx);
            throw new Error('Synthetic logout commit failure');
          },
        );

        await expect(prepareLogout()).rejects.toThrow(
          'Synthetic logout commit failure',
        );
      });
    });

    it('does not alter the existing preparation contract', async () => {
      prepareRows();

      await prepare();

      expect(tx.authPreparationRequest.findUnique).not.toHaveBeenCalled();

      expect(tx.authPreparationRequest.create).not.toHaveBeenCalled();
    });

    it('rejects a stale context before reading the request', async () => {
      prepareRows({ revision: 2n });

      await expect(prepareDurable()).rejects.toBeInstanceOf(ConflictException);

      expect(tx.authPreparationRequest.findUnique).not.toHaveBeenCalled();
    });

    it('rejects a mismatched context credential', async () => {
      prepareRows({
        credentialHash: recovery.credentialHash,
      });

      await expect(prepareDurable()).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      expect(tx.authPreparationRequest.findUnique).not.toHaveBeenCalled();
    });
  });
});
