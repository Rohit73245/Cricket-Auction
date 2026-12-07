import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  PrismaService,
} from '../../prisma.service.js';

import {
  SessionLookupService,
} from './session-lookup.service.js';

const USER_ID =
  '12345678-1234-4234-8234-123456789abc';

const SESSION_ID =
  'abcdef12-1234-4234-8234-123456789abc';

const OTHER_ID =
  'abcdef12-5678-4234-8234-123456789abc';

const NOW = Date.parse(
  '2026-12-06T10:00:00.000Z',
);

const INVALID_MESSAGE =
  'Invalid authentication credentials.';

const UNAVAILABLE_MESSAGE =
  'Authentication temporarily unavailable. Please try again.';

function activeSession() {
  return {
    id: SESSION_ID,
    userId: USER_ID,
    createdAt: new Date(NOW - 60_000),
    expiresAt: new Date(NOW + 3_600_000),
    lastUsedAt: new Date(NOW - 30_000),
    updatedAt: new Date(NOW - 30_000),
    revokedAt: null as Date | null,
  };
}

describe('SessionLookupService', () => {
  const findUnique = vi.fn();
  const update = vi.fn();
  const updateMany = vi.fn();
  const create = vi.fn();
  const remove = vi.fn();
  const transaction = vi.fn();

  const prisma = {
    authSession: {
      findUnique,
      update,
      updateMany,
      create,
      delete: remove,
    },
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new SessionLookupService(prisma);

  beforeEach(() => {
    vi.resetAllMocks();

    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    findUnique.mockResolvedValue(activeSession());
  });

  afterEach(() => {
    expect(update).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();

    vi.restoreAllMocks();
  });

  it('returns immutable safe session metadata', async () => {
    const row = activeSession();

    const result = await service.findActiveSession(
      USER_ID,
      SESSION_ID,
    );

    expect(result).toEqual({
      sessionId: SESSION_ID,
      userId: USER_ID,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      lastUsedAt: row.lastUsedAt.toISOString(),
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses a restricted read-only database projection', async () => {
    await service.findActiveSession(
      USER_ID,
      SESSION_ID,
    );

    expect(findUnique).toHaveBeenCalledTimes(1);

    expect(findUnique).toHaveBeenCalledWith({
      where: {
        id: SESSION_ID,
        userId: USER_ID,
      },
      select: {
        id: true,
        userId: true,
        createdAt: true,
        expiresAt: true,
        lastUsedAt: true,
        updatedAt: true,
        revokedAt: true,
      },
    });
  });

  it('normalizes valid uppercase identifiers', async () => {
    const result = await service.findActiveSession(
      USER_ID.toUpperCase(),
      SESSION_ID.toUpperCase(),
    );

    expect(result.userId).toBe(USER_ID);
    expect(result.sessionId).toBe(SESSION_ID);
  });

  it.each([
    undefined,
    null,
    '',
    'invalid',
    ' ',
    123,
    true,
    {},
    [],
    Symbol('identifier'),
  ])('rejects malformed user identifier %#', async (id) => {
    await expect(
      service.findActiveSession(id, SESSION_ID),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    '',
    'invalid',
    ' ',
    123,
    true,
    {},
    [],
    Symbol('identifier'),
  ])('rejects malformed session identifier %#', async (id) => {
    await expect(
      service.findActiveSession(USER_ID, id),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(findUnique).not.toHaveBeenCalled();
  });

  it('rejects an unknown session', async () => {
    findUnique.mockResolvedValue(null);

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects incorrect account ownership', async () => {
    findUnique.mockResolvedValue({
      ...activeSession(),
      userId: OTHER_ID,
    });

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).rejects.toThrow(INVALID_MESSAGE);
  });

  it('rejects an incorrect session identity', async () => {
    findUnique.mockResolvedValue({
      ...activeSession(),
      id: OTHER_ID,
    });

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).rejects.toThrow(INVALID_MESSAGE);
  });

  it('rejects a revoked session', async () => {
    findUnique.mockResolvedValue({
      ...activeSession(),
      revokedAt: new Date(NOW - 1000),
      updatedAt: new Date(NOW - 1000),
    });

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([-1000, -1, 0])(
    'rejects expiration offset %s ms',
    async (offset) => {
      findUnique.mockResolvedValue({
        ...activeSession(),
        expiresAt: new Date(NOW + offset),
      });

      await expect(
        service.findActiveSession(USER_ID, SESSION_ID),
      ).rejects.toThrow(INVALID_MESSAGE);
    },
  );

  it('accepts one millisecond before expiration', async () => {
    findUnique.mockResolvedValue({
      ...activeSession(),
      expiresAt: new Date(NOW + 1),
    });

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).resolves.toMatchObject({
      sessionId: SESSION_ID,
    });
  });

  it('evaluates expiration after the database read', async () => {
    findUnique.mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue(NOW + 100);

      return {
        ...activeSession(),
        expiresAt: new Date(NOW + 100),
      };
    });

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).rejects.toThrow(INVALID_MESSAGE);
  });

  it.each([
    'createdAt',
    'expiresAt',
    'lastUsedAt',
    'updatedAt',
  ] as const)(
    'rejects invalid persisted %s',
    async (field) => {
      findUnique.mockResolvedValue({
        ...activeSession(),
        [field]: new Date(NaN),
      });

      await expect(
        service.findActiveSession(USER_ID, SESSION_ID),
      ).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    },
  );

  it.each([
    undefined,
    null,
    '',
    '2026-12-06',
    123,
    {},
    new Date(0),
    new Date(-1),
  ])('rejects invalid timestamp value %#', async (value) => {
    findUnique.mockResolvedValue({
      ...activeSession(),
      createdAt: value,
    });

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).rejects.toThrow(UNAVAILABLE_MESSAGE);
  });

  it.each([
    {
      expiresAt: new Date(NOW - 60_000),
    },
    {
      lastUsedAt: new Date(NOW - 60_001),
    },
    {
      lastUsedAt: new Date(NOW + 3_600_000),
    },
    {
      updatedAt: new Date(NOW - 30_001),
    },
    {
      createdAt: new Date(NOW + 1),
    },
    {
      lastUsedAt: new Date(NOW + 1),
    },
    {
      updatedAt: new Date(NOW + 1),
    },
    {
      revokedAt: new Date(NOW - 30_001),
    },
    {
      revokedAt: new Date(NOW + 1),
    },
    {
      revokedAt: new Date(NaN),
    },
  ])('rejects inconsistent persisted state %#', async (patch) => {
    findUnique.mockResolvedValue({
      ...activeSession(),
      ...patch,
    });

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).rejects.toThrow(UNAVAILABLE_MESSAGE);
  });

  it.each([
    NaN,
    Infinity,
    -Infinity,
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER,
  ])('rejects an invalid server timestamp %#', async (now) => {
    vi.mocked(Date.now).mockReturnValue(now);

    await expect(
      service.findActiveSession(USER_ID, SESSION_ID),
    ).rejects.toThrow(UNAVAILABLE_MESSAGE);
  });

  it('sanitizes database errors', async () => {
    findUnique.mockRejectedValue(
      new Error('Synthetic confidential database error'),
    );

    const error = await service.findActiveSession(
      USER_ID,
      SESSION_ID,
    ).catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(
      ServiceUnavailableException,
    );

    const exception =
      error as ServiceUnavailableException;

    expect(exception.getStatus()).toBe(503);

    expect(exception.message).toBe(
      UNAVAILABLE_MESSAGE,
    );

    expect(
      JSON.stringify(exception.getResponse()),
    ).not.toContain(
      'Synthetic confidential database error',
    );
  });

  it('never returns unexpected credential fields', async () => {
    findUnique.mockResolvedValue({
      ...activeSession(),
      refreshTokenHash: 'synthetic-secret-hash',
      passwordHash: 'synthetic-password-hash',
      refreshToken: 'synthetic-secret-token',
      refreshTokenHistory: [],
    });

    const result = await service.findActiveSession(
      USER_ID,
      SESSION_ID,
    );

    expect(Object.keys(result).sort()).toEqual([
      'createdAt',
      'expiresAt',
      'lastUsedAt',
      'sessionId',
      'userId',
    ]);

    expect(JSON.stringify(result)).not.toContain(
      'synthetic',
    );
  });

  it('does not mutate the returned database row', async () => {
    const row = activeSession();
    const before = JSON.stringify(row);

    findUnique.mockResolvedValue(row);

    await service.findActiveSession(
      USER_ID,
      SESSION_ID,
    );

    expect(JSON.stringify(row)).toBe(before);
  });
});
