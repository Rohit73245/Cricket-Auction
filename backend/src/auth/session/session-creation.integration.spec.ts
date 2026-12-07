import 'reflect-metadata';

import {
  Inject,
  Injectable,
  Module,
} from '@nestjs/common';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  createHash,
} from 'node:crypto';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  SessionModule,
} from './session.module.js';

import {
  SessionCreationService,
} from './session-creation.service.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

const USER_ID =
  'abcdef12-1234-4123-8123-123456789abc';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$'
  + Buffer.alloc(16, 1).toString('base64').replace(/=+$/, '')
  + '$'
  + Buffer.alloc(32, 2).toString('base64').replace(/=+$/, '');

const TTL_SECONDS = 86400;

@Injectable()
class FirstSessionConsumer {
  constructor(
    @Inject(SessionCreationService)
    readonly sessions: SessionCreationService,

    @Inject(RefreshTokenService)
    readonly tokens: RefreshTokenService,
  ) {}
}

@Injectable()
class SecondSessionConsumer {
  constructor(
    @Inject(SessionCreationService)
    readonly sessions: SessionCreationService,
  ) {}
}

@Module({
  imports: [SessionModule],
  providers: [FirstSessionConsumer],
  exports: [FirstSessionConsumer],
})
class FirstSessionConsumerModule {}

@Module({
  imports: [SessionModule],
  providers: [SecondSessionConsumer],
  exports: [SecondSessionConsumer],
})
class SecondSessionConsumerModule {}

function createDatabaseMock() {
  const create = vi.fn(async (input: {
    data: {
      userId: string;
      refreshTokenHash: string;
      createdAt: Date;
      expiresAt: Date;
    };
  }) => ({
    id: SESSION_ID,
    userId: input.data.userId,
    createdAt: input.data.createdAt,
    expiresAt: input.data.expiresAt,
  }));

  const tx = {
    $executeRaw: vi.fn(async () => 0),

    $queryRaw: vi.fn(async (
      sql: TemplateStringsArray,
      ..._parameters: unknown[]
    ) => {
      const text = Array.from(sql).join('?');

      if (text.includes('FOR UPDATE')) {
        return [{ id: USER_ID }];
      }

      if (text.includes('pg_advisory_xact_lock')) {
        return [{ acquired: 1 }];
      }

      throw new Error('Unexpected synthetic SQL');
    }),

    user: {
      findUnique: vi.fn(async () => ({
        id: USER_ID,
        passwordHash: PASSWORD_HASH,
      })),
    },

    authSession: {
      findUnique: vi.fn(async () => null),
      create,
    },

    authRefreshTokenHistory: {
      findUnique: vi.fn(async () => null),
    },
  };

  const prisma = {
    $transaction: vi.fn(async (
      callback: (
        transaction: typeof tx,
      ) => Promise<unknown>,
      _options: unknown,
    ) => callback(tx)),
  };

  return { prisma, tx, create };
}

describe('Session creation module integration', () => {
  let testingModule: TestingModule;

  let service: SessionCreationService;

  let database: ReturnType<typeof createDatabaseMock>;

  beforeEach(async () => {
    database = createDatabaseMock();

    testingModule = await Test.createTestingModule({
      imports: [
        SessionModule,
        FirstSessionConsumerModule,
        SecondSessionConsumerModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(database.prisma)
      .overrideProvider(AUTH_CONFIG)
      .useValue(Object.freeze({
        refreshTokenTtlSeconds: TTL_SECONDS,
      }))
      .compile();

    await testingModule.init();

    service = testingModule.get(
      SessionCreationService,
    );
  });

  afterEach(async () => {
    await testingModule?.close();
  });

  it('resolves the registered session creation service', () => {
    expect(service).toBeInstanceOf(
      SessionCreationService,
    );
  });

  it('registers the service inside SessionModule', () => {
    expect(
      testingModule.select(SessionModule).get(
        SessionCreationService,
        { strict: true },
      ),
    ).toBe(service);
  });

  it('exports session creation to an importing module', () => {
    expect(
      testingModule.get(FirstSessionConsumer).sessions,
    ).toBe(service);
  });

  it('shares the same service across importing modules', () => {
    expect(
      testingModule.get(FirstSessionConsumer).sessions,
    ).toBe(
      testingModule.get(SecondSessionConsumer).sessions,
    );
  });

  it('continues exporting the refresh-token service', () => {
    expect(
      testingModule.get(FirstSessionConsumer).tokens,
    ).toBe(
      testingModule.get(RefreshTokenService),
    );
  });

  it('does not access the database during initialization', () => {
    expect(
      database.prisma.$transaction,
    ).not.toHaveBeenCalled();

    expect(database.create).not.toHaveBeenCalled();
  });

  it('uses the injected database provider for creation', async () => {
    const result =
      await service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      );

    expect(result.sessionId).toBe(SESSION_ID);

    expect(
      database.prisma.$transaction,
    ).toHaveBeenCalledTimes(1);

    expect(database.create).toHaveBeenCalledTimes(1);
  });

  it('uses the injected configured session lifetime', async () => {
    const result =
      await service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      );

    expect(
      Date.parse(result.expiresAt)
      - Date.parse(result.createdAt),
    ).toBe(TTL_SECONDS * 1000);
  });

  it('uses the shared injected refresh-token provider', async () => {
    const tokens = testingModule.get(
      RefreshTokenService,
    );

    const generate = vi.spyOn(tokens, 'generate');

    try {
      const result =
        await service.createForVerifiedPassword(
          USER_ID,
          PASSWORD_HASH,
        );

      expect(generate).toHaveBeenCalledTimes(1);

      const stored =
        database.create.mock.calls[0][0].data;

      expect(stored.refreshTokenHash).toBe(
        createHash('sha256')
          .update(result.refreshToken, 'utf8')
          .digest('hex'),
      );
    } finally {
      generate.mockRestore();
    }
  });

  it('rejects invalid credentials without database access', async () => {
    await expect(
      service.createForVerifiedPassword(
        'invalid',
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(
      database.prisma.$transaction,
    ).not.toHaveBeenCalled();
  });

  it('sanitizes failures from the injected database', async () => {
    database.prisma.$transaction.mockRejectedValueOnce(
      new Error('Synthetic confidential database failure'),
    );

    await expect(
      service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      ),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });
  });

  it('does not expose hashes in returned credentials', async () => {
    const result =
      await service.createForVerifiedPassword(
        USER_ID,
        PASSWORD_HASH,
      );

    expect(Object.isFrozen(result)).toBe(true);

    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('tokenHash');
    expect(result).not.toHaveProperty('refreshTokenHash');
  });
});
