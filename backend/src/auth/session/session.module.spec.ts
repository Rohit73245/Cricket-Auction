import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { Module } from '@nestjs/common';

import {
  Test,
} from '@nestjs/testing';

import type {
  TestingModule,
} from '@nestjs/testing';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  SessionCreationService,
} from './session-creation.service.js';

import {
  SessionRotationService,
} from './session-rotation.service.js';

import {
  SessionLookupService,
} from './session-lookup.service.js';

import {
  SessionRevocationService,
} from './session-revocation.service.js';

import {
  SessionModule,
} from './session.module.js';

const CONSUMER = Symbol('SESSION_SERVICE_CONSUMER');

type SessionConsumer = {
  lookup: SessionLookupService;
  revocation: SessionRevocationService;
  creation: SessionCreationService;
  rotation: SessionRotationService;
  refreshTokens: RefreshTokenService;
};

@Module({
  imports: [SessionModule],
  providers: [
    {
      provide: CONSUMER,
      inject: [
        SessionLookupService,
        SessionRevocationService,
        SessionCreationService,
        SessionRotationService,
        RefreshTokenService,
      ],
      useFactory: (
        lookup: SessionLookupService,
        revocation: SessionRevocationService,
        creation: SessionCreationService,
        rotation: SessionRotationService,
        refreshTokens: RefreshTokenService,
      ): SessionConsumer => ({
        lookup,
        revocation,
        creation,
        rotation,
        refreshTokens,
      }),
    },
  ],
  exports: [CONSUMER],
})
class SessionConsumerModule {}

const USER_ID =
  'abcdef12-1111-4111-8111-111111111111';

const SESSION_ID =
  'abcdef12-2222-4222-8222-222222222222';

const INVALID_MESSAGE =
  'Invalid authentication credentials.';

const UNAVAILABLE_MESSAGE =
  'Authentication temporarily unavailable. Please try again.';

describe('SessionModule lookup and revocation integration', () => {
  let testingModule: TestingModule | undefined;
  let consumer: SessionConsumer;

  const findUnique = vi.fn();
  const transaction = vi.fn();
  const updateMany = vi.fn();
  const update = vi.fn();
  const create = vi.fn();
  const remove = vi.fn();

  const prisma = {
    authSession: {
      findUnique,
      updateMany,
      update,
      create,
      delete: remove,
    },
    $transaction: transaction,
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    findUnique.mockResolvedValue(null);

    transaction.mockRejectedValue(
      new Error('Synthetic confidential database failure'),
    );

    testingModule = await Test.createTestingModule({
      imports: [SessionConsumerModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(AUTH_CONFIG)
      .useValue({})
      .compile();

    consumer = testingModule.get<SessionConsumer>(
      CONSUMER,
    );
  });

  afterEach(async () => {
    try {
      await testingModule?.close();
    } finally {
      testingModule = undefined;
      vi.restoreAllMocks();
    }
  });

  it('registers lookup inside SessionModule', () => {
    const service = testingModule!
      .select(SessionModule)
      .get(SessionLookupService, { strict: true });

    expect(service).toBeInstanceOf(
      SessionLookupService,
    );
  });

  it('registers revocation inside SessionModule', () => {
    const service = testingModule!
      .select(SessionModule)
      .get(SessionRevocationService, { strict: true });

    expect(service).toBeInstanceOf(
      SessionRevocationService,
    );
  });

  it('exports lookup to a consuming module', () => {
    expect(consumer.lookup).toBeInstanceOf(
      SessionLookupService,
    );
  });

  it('exports revocation to a consuming module', () => {
    expect(consumer.revocation).toBeInstanceOf(
      SessionRevocationService,
    );
  });

  it('preserves the creation service export', () => {
    expect(consumer.creation).toBeInstanceOf(
      SessionCreationService,
    );
  });

  it('preserves the rotation service export', () => {
    expect(consumer.rotation).toBeInstanceOf(
      SessionRotationService,
    );
  });

  it('preserves the refresh-token service export', () => {
    expect(consumer.refreshTokens).toBeInstanceOf(
      RefreshTokenService,
    );
  });

  it('reuses the registered lookup instance', () => {
    expect(consumer.lookup).toBe(
      testingModule!
        .select(SessionModule)
        .get(SessionLookupService, { strict: true }),
    );
  });

  it('reuses the registered revocation instance', () => {
    expect(consumer.revocation).toBe(
      testingModule!
        .select(SessionModule)
        .get(SessionRevocationService, { strict: true }),
    );
  });

  it('does not perform database operations during compilation', () => {
    expect(findUnique).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('injects Prisma into the lookup service', async () => {
    await expect(
      consumer.lookup.findActiveSession(
        USER_ID,
        SESSION_ID,
      ),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(findUnique).toHaveBeenCalledOnce();

    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: SESSION_ID,
          userId: USER_ID,
        },
      }),
    );

    expect(transaction).not.toHaveBeenCalled();
  });

  it('resolves active session metadata through injected Prisma', async () => {
    const now = Date.now();

    findUnique.mockResolvedValue({
      id: SESSION_ID,
      userId: USER_ID,
      createdAt: new Date(now - 60000),
      expiresAt: new Date(now + 3600000),
      lastUsedAt: new Date(now - 30000),
      updatedAt: new Date(now - 30000),
      revokedAt: null,
    });

    const result = await consumer.lookup.findActiveSession(
      USER_ID,
      SESSION_ID,
    );

    expect(result).toEqual({
      sessionId: SESSION_ID,
      userId: USER_ID,
      createdAt: new Date(now - 60000).toISOString(),
      expiresAt: new Date(now + 3600000).toISOString(),
      lastUsedAt: new Date(now - 30000).toISOString(),
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(transaction).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('injects Prisma into single-session revocation', async () => {
    await expect(
      consumer.revocation.revokeSession(
        USER_ID,
        SESSION_ID,
      ),
    ).rejects.toThrow(UNAVAILABLE_MESSAGE);

    expect(transaction).toHaveBeenCalledOnce();
  });

  it('injects Prisma into account-wide revocation', async () => {
    await expect(
      consumer.revocation.revokeAllSessions(USER_ID),
    ).rejects.toThrow(UNAVAILABLE_MESSAGE);

    expect(transaction).toHaveBeenCalledOnce();
  });

  it('preserves lookup identifier validation', async () => {
    await expect(
      consumer.lookup.findActiveSession(
        'invalid',
        SESSION_ID,
      ),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(findUnique).not.toHaveBeenCalled();
  });

  it('preserves single-session identifier validation', async () => {
    await expect(
      consumer.revocation.revokeSession(
        USER_ID,
        'invalid',
      ),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(transaction).not.toHaveBeenCalled();
  });

  it('preserves account-wide identifier validation', async () => {
    await expect(
      consumer.revocation.revokeAllSessions('invalid'),
    ).rejects.toThrow(INVALID_MESSAGE);

    expect(transaction).not.toHaveBeenCalled();
  });
});
