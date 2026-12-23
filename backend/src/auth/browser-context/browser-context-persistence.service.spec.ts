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

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from './browser-context-credential.service.js';

import {
  BrowserContextPersistenceService,
} from './browser-context-persistence.service.js';

describe('BrowserContextPersistenceService', () => {
  const credentials =
    new BrowserContextCredentialService();

  const generated = credentials.generate();

  const id =
    '18000000-0000-4000-8000-000000000001';

  const createdAt = new Date(
    '2026-12-14T00:00:00.000Z',
  );

  const expiresAt = new Date(
    '2026-12-15T00:00:00.000Z',
  );

  const now = new Date(
    '2026-12-14T12:00:00.000Z',
  );

  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    authBrowserContext: {
      create: vi.fn(),
      updateMany: vi.fn(),
    },
  };

  const prisma = {
    $transaction: vi.fn(),
  };

  const service =
    new BrowserContextPersistenceService(
      prisma as unknown as PrismaService,
      credentials,
    );

  function snapshot(
    overrides: Record<string, unknown> = {},
  ) {
    return {
      id,
      credentialHash: generated.credentialHash,
      cookieSlot: generated.cookieSlot,
      status: 'PREPARED',
      revision: 0n,
      createdAt,
      expiresAt,
      ...overrides,
    };
  }

  function confirmationRows(
    rows: unknown[] = [snapshot()],
    timestamp: Date = now,
  ) {
    tx.$queryRaw
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce([
        { now: timestamp },
      ]);
  }

  function confirm() {
    return service.confirm(
      generated.cookieSlot,
      generated.credential,
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();

    prisma.$transaction.mockImplementation(
      async (
        callback: (client: typeof tx) =>
          Promise<unknown>,
      ) => callback(tx),
    );

    tx.$executeRaw.mockResolvedValue(0);

    tx.authBrowserContext.updateMany
      .mockResolvedValue({ count: 1 });
  });

  it('prepares a context with fixed expiry', async () => {
    tx.$queryRaw.mockResolvedValueOnce([
      { now: createdAt },
    ]);

    tx.authBrowserContext.create
      .mockImplementation(async (input) => ({
        id,
        cookieSlot: input.data.cookieSlot,
        expiresAt: input.data.expiresAt,
      }));

    const result = await service.prepare();

    expect(result.id).toBe(id);
    expect(result.expiresAt).toEqual(expiresAt);

    expect(
      credentials.isValidCredential(
        result.credential,
      ),
    ).toBe(true);

    const input =
      tx.authBrowserContext.create.mock.calls[0][0];

    expect(input.data.status).toBe('PREPARED');
    expect(input.data.revision).toBe(0n);

    expect(input.data.credentialHash).toBe(
      credentials.hashCredential(result.credential),
    );

    expect(input.data).not.toHaveProperty(
      'credential',
    );

    expect(input.data.cookieSlot).toBe(
      result.cookieSlot,
    );
  });

  it('rejects an invalid database timestamp', async () => {
    tx.$queryRaw.mockResolvedValueOnce([
      { now: new Date(NaN) },
    ]);

    await expect(service.prepare()).rejects.toThrow(
      'Authentication database clock unavailable',
    );

    expect(
      tx.authBrowserContext.create,
    ).not.toHaveBeenCalled();
  });

  it('rejects an empty database clock result', async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);

    await expect(service.prepare()).rejects.toThrow();

    expect(
      tx.authBrowserContext.create,
    ).not.toHaveBeenCalled();
  });

  it('propagates persistence failure without returning credentials', async () => {
    tx.$queryRaw.mockResolvedValueOnce([
      { now: createdAt },
    ]);

    tx.authBrowserContext.create
      .mockRejectedValueOnce(
        new Error('Synthetic persistence failure'),
      );

    await expect(service.prepare()).rejects.toThrow(
      'Synthetic persistence failure',
    );
  });

  it('confirms a valid prepared context', async () => {
    confirmationRows();

    await expect(confirm()).resolves.toEqual({
      id,
      cookieSlot: generated.cookieSlot,
      revision: 1n,
      expiresAt,
    });

    expect(
      tx.authBrowserContext.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id,
        cookieSlot: generated.cookieSlot,
        status: 'PREPARED',
        revision: 0n,
        expiresAt: { gt: now },
      },
      data: {
        status: 'ACTIVE',
        revision: { increment: 1n },
      },
    });
  });


  it('reconciles a lost confirmation response without mutation', async () => {
    confirmationRows([
      snapshot({ status: 'ACTIVE', revision: 1n }),
    ]);

    await expect(confirm()).resolves.toEqual({
      id,
      cookieSlot: generated.cookieSlot,
      revision: 1n,
      expiresAt,
    });

    expect(tx.authBrowserContext.updateMany)
      .not.toHaveBeenCalled();

    expect(tx.authBrowserContext.create)
      .not.toHaveBeenCalled();
  });

  it('preserves the original expiry across repeated confirmation', async () => {
    confirmationRows([
      snapshot({ status: 'ACTIVE', revision: 1n }),
    ]);

    confirmationRows([
      snapshot({ status: 'ACTIVE', revision: 1n }),
    ]);

    const first = await confirm();
    const second = await confirm();

    expect(first).toEqual(second);
    expect(second.expiresAt).toEqual(expiresAt);

    expect(tx.authBrowserContext.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([0n, 2n, 3n, -1n])(
    'rejects active context revision %s',
    async revision => {
      confirmationRows([
        snapshot({ status: 'ACTIVE', revision }),
      ]);

      await expect(confirm()).rejects.toBeInstanceOf(
        ConflictException,
      );

      expect(tx.authBrowserContext.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it.each(['SUPERSEDED', 'EXPIRED', 'REVOKED'])(
    'rejects replay against terminal context %s',
    async status => {
      confirmationRows([
        snapshot({ status, revision: 1n }),
      ]);

      await expect(confirm()).rejects.toBeInstanceOf(
        ConflictException,
      );

      expect(tx.authBrowserContext.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    new Date(createdAt.getTime() - 1),
    expiresAt,
    new Date(expiresAt.getTime() + 1),
  ])('rejects replay outside lifetime %s', async timestamp => {
    confirmationRows([
      snapshot({ status: 'ACTIVE', revision: 1n }),
    ], timestamp);

    await expect(confirm()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(tx.authBrowserContext.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejects replay without original credential possession', async () => {
    confirmationRows([
      snapshot({
        status: 'ACTIVE',
        revision: 1n,
        credentialHash: credentials.generate().credentialHash,
      }),
    ]);

    await expect(confirm()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(tx.authBrowserContext.updateMany)
      .not.toHaveBeenCalled();
  });

  it('locks the context before checking its lifetime', async () => {
    confirmationRows();

    await confirm();

    const firstQuery =
      tx.$queryRaw.mock.calls[0][0];

    expect(
      Array.from(firstQuery).join(' '),
    ).toContain('FOR UPDATE');

    expect(
      tx.$queryRaw.mock.calls[0][1],
    ).toBe(generated.cookieSlot);

    expect(
      Array.from(
        tx.$queryRaw.mock.calls[1][0],
      ).join(' '),
    ).toContain('clock_timestamp()');
  });

  it('uses bounded transaction settings', async () => {
    confirmationRows();

    await confirm();

    expect(
      prisma.$transaction.mock.calls[0][1],
    ).toEqual({
      isolationLevel: 'ReadCommitted',
      maxWait: 5000,
      timeout: 10000,
    });

    expect(
      Array.from(
        tx.$executeRaw.mock.calls[0][0],
      ).join(' '),
    ).toContain("lock_timeout = '3s'");
  });

  it.each([
    null,
    undefined,
    '',
    'invalid',
    'A'.repeat(64),
  ])('rejects malformed slot %j', async (slot) => {
    await expect(
      service.confirm(slot, generated.credential),
    ).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(
      prisma.$transaction,
    ).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    '',
    'invalid',
  ])('rejects malformed credential %j', async (value) => {
    await expect(
      service.confirm(generated.cookieSlot, value),
    ).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(
      prisma.$transaction,
    ).not.toHaveBeenCalled();
  });

  it('rejects an unknown context', async () => {
    confirmationRows([]);

    await expect(confirm()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects ambiguous context results', async () => {
    confirmationRows([snapshot(), snapshot()]);

    await expect(confirm()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a mismatched cookie slot', async () => {
    confirmationRows([
      snapshot({
        cookieSlot: 'a'.repeat(64),
      }),
    ]);

    await expect(confirm()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects incorrect credential possession', async () => {
    confirmationRows([
      snapshot({
        credentialHash:
          credentials.generate().credentialHash,
      }),
    ]);

    await expect(confirm()).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(
      tx.authBrowserContext.updateMany,
    ).not.toHaveBeenCalled();
  });

  it.each([
    'ACTIVE',
    'SUPERSEDED',
    'EXPIRED',
    'REVOKED',
  ])('rejects context status %s', async (status) => {
    confirmationRows([
      snapshot({ status }),
    ]);

    await expect(confirm()).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(
      tx.authBrowserContext.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('rejects confirmation at exact expiry', async () => {
    confirmationRows(
      [snapshot()],
      expiresAt,
    );

    await expect(confirm()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects a noninitial prepared revision', async () => {
    confirmationRows([
      snapshot({ revision: 1n }),
    ]);

    await expect(confirm()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects a negative revision', async () => {
    confirmationRows([
      snapshot({ revision: -1n }),
    ]);

    await expect(confirm()).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it.each([0, 2])(
    'rejects unexpected update count %s',
    async (count) => {
      confirmationRows();

      tx.authBrowserContext.updateMany
        .mockResolvedValueOnce({ count });

      await expect(confirm()).rejects.toBeInstanceOf(
        ConflictException,
      );
    },
  );

  it('does not return success when transaction commit fails', async () => {
    confirmationRows();

    prisma.$transaction.mockImplementationOnce(
      async (
        callback: (client: typeof tx) =>
          Promise<unknown>,
      ) => {
        await callback(tx);
        throw new Error('Synthetic commit failure');
      },
    );

    await expect(confirm()).rejects.toThrow(
      'Synthetic commit failure',
    );
  });
});
