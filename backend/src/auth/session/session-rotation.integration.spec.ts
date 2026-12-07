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
  PrismaService,
} from '../../prisma.service.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';

import {
  SessionModule,
} from './session.module.js';

import {
  SessionRotationService,
} from './session-rotation.service.js';

import {
  SessionCreationService,
} from './session-creation.service.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

@Injectable()
class FirstRotationConsumer {
  constructor(
    @Inject(SessionRotationService)
    readonly rotation: SessionRotationService,

    @Inject(SessionCreationService)
    readonly creation: SessionCreationService,

    @Inject(RefreshTokenService)
    readonly tokens: RefreshTokenService,
  ) {}
}

@Injectable()
class SecondRotationConsumer {
  constructor(
    @Inject(SessionRotationService)
    readonly rotation: SessionRotationService,
  ) {}
}

@Module({
  imports: [SessionModule],
  providers: [FirstRotationConsumer],
  exports: [FirstRotationConsumer],
})
class FirstRotationConsumerModule {}

@Module({
  imports: [SessionModule],
  providers: [SecondRotationConsumer],
  exports: [SecondRotationConsumer],
})
class SecondRotationConsumerModule {}

function createDatabaseMock() {
  const tx = {
    $executeRaw: vi.fn(async () => 0),

    $queryRaw: vi.fn(async (
      sql: TemplateStringsArray,
      ...parameters: unknown[]
    ) => {
      const statement = Array.from(sql)
        .join('?')
        .replace(/\s+/g, ' ')
        .trim();

      const expected =
        'SELECT s."id" AS "sessionId", ' +
        's."userId" AS "userId", ' +
        "'CURRENT'::text AS \"source\" " +
        'FROM "AuthSession" AS s ' +
        'WHERE s."refreshTokenHash" = ? ' +
        'UNION ALL ' +
        'SELECT s."id" AS "sessionId", ' +
        's."userId" AS "userId", ' +
        "'HISTORICAL'::text AS \"source\" " +
        'FROM "AuthRefreshTokenHistory" AS h ' +
        'INNER JOIN "AuthSession" AS s ' +
        'ON s."id" = h."sessionId" ' +
        'WHERE h."tokenHash" = ?';

      const hash = parameters[0];

      if (
        statement !== expected ||
        parameters.length !== 2 ||
        typeof hash !== 'string' ||
        hash.length !== 64 ||
        /[^0-9a-f]/.test(hash) ||
        parameters[1] !== hash
      ) {
        throw new Error('Unexpected synthetic SQL');
      }

      return [];
    }),

    authSession: {
      findUnique: vi.fn(async () => null),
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

  return { prisma, tx };
}

describe('Session rotation module integration', () => {
  let testingModule: TestingModule;
  let service: SessionRotationService;
  let tokens: RefreshTokenService;
  let database: ReturnType<typeof createDatabaseMock>;

  beforeEach(async () => {
    database = createDatabaseMock();

    testingModule = await Test.createTestingModule({
      imports: [
        SessionModule,
        FirstRotationConsumerModule,
        SecondRotationConsumerModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(database.prisma)
      .overrideProvider(AUTH_CONFIG)
      .useValue(Object.freeze({
        refreshTokenTtlSeconds: 2592000,
      }))
      .compile();

    await testingModule.init();

    service = testingModule.get(
      SessionRotationService,
    );

    tokens = testingModule.get(
      RefreshTokenService,
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await testingModule?.close();
  });

  it('resolves the rotation service through NestJS', () => {
    expect(service).toBeInstanceOf(
      SessionRotationService,
    );
  });

  it('registers rotation inside SessionModule', () => {
    expect(
      testingModule.select(SessionModule).get(
        SessionRotationService,
        { strict: true },
      ),
    ).toBe(service);
  });

  it('exports rotation to an importing module', () => {
    expect(
      testingModule.get(FirstRotationConsumer).rotation,
    ).toBe(service);
  });

  it('shares rotation across importing modules', () => {
    expect(
      testingModule.get(FirstRotationConsumer).rotation,
    ).toBe(
      testingModule.get(SecondRotationConsumer).rotation,
    );
  });

  it('reuses the registered rotation instance', () => {
    expect(
      testingModule.get(SessionRotationService),
    ).toBe(service);
  });

  it('preserves the existing creation service export', () => {
    expect(
      testingModule.get(FirstRotationConsumer).creation,
    ).toBe(
      testingModule.get(SessionCreationService),
    );
  });

  it('preserves the existing refresh-token export', () => {
    expect(
      testingModule.get(FirstRotationConsumer).tokens,
    ).toBe(tokens);
  });

  it('does not perform transactions during initialization', () => {
    expect(
      database.prisma.$transaction,
    ).not.toHaveBeenCalled();

    expect(
      database.tx.$executeRaw,
    ).not.toHaveBeenCalled();

    expect(
      database.tx.$queryRaw,
    ).not.toHaveBeenCalled();
  });

  it('rejects malformed tokens without database access', async () => {
    await expect(
      service.rotate('invalid'),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(
      database.prisma.$transaction,
    ).not.toHaveBeenCalled();
  });

  it('uses the shared injected refresh-token provider', async () => {
    const generated = tokens.generate();

    const hash = vi.spyOn(
      tokens,
      'hashPresentedToken',
    );

    await expect(
      service.rotate(generated.token),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(hash).toHaveBeenCalledTimes(1);

    expect(hash).toHaveBeenCalledWith(
      generated.token,
    );
  });

  it('uses the injected database transaction provider', async () => {
    const generated = tokens.generate();

    await expect(
      service.rotate(generated.token),
    ).rejects.toMatchObject({
      status: 401,
    });

    expect(
      database.prisma.$transaction,
    ).toHaveBeenCalledTimes(1);

    expect(
      database.prisma.$transaction,
    ).toHaveBeenCalledWith(
      expect.any(Function),
      SESSION_TRANSACTION_OPTIONS,
    );

    expect(
      database.tx.$executeRaw,
    ).toHaveBeenCalledTimes(1);

    expect(
      database.tx.authSession.findUnique,
    ).not.toHaveBeenCalled();

    expect(
      database.tx.authRefreshTokenHistory.findUnique,
    ).not.toHaveBeenCalled();

    expect(
      database.tx.$queryRaw,
    ).toHaveBeenCalledTimes(1);

    expect(
      database.tx.$queryRaw,
    ).toHaveBeenCalledWith(
      expect.any(Array),
      generated.tokenHash,
      generated.tokenHash,
    );
  });

  it('sanitizes injected database transaction failures', async () => {
    database.prisma.$transaction.mockRejectedValueOnce(
      new Error('Synthetic confidential database failure'),
    );

    await expect(
      service.rotate(tokens.generate().token),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });
  });

  it('sanitizes failures from the shared token provider', async () => {
    const generated = tokens.generate();

    vi.spyOn(
      tokens,
      'hashPresentedToken',
    ).mockImplementationOnce(() => {
      throw new Error('Synthetic confidential hashing failure');
    });

    await expect(
      service.rotate(generated.token),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expect(
      database.prisma.$transaction,
    ).not.toHaveBeenCalled();
  });

  it('supports independent isolated module initialization', async () => {
    const isolatedDatabase = createDatabaseMock();

    const isolated = await Test.createTestingModule({
      imports: [SessionModule],
    })
      .overrideProvider(PrismaService)
      .useValue(isolatedDatabase.prisma)
      .overrideProvider(AUTH_CONFIG)
      .useValue(Object.freeze({
        refreshTokenTtlSeconds: 2592000,
      }))
      .compile();

    try {
      await isolated.init();

      const isolatedRotation = isolated.get(
        SessionRotationService,
      );

      expect(isolatedRotation).toBeInstanceOf(
        SessionRotationService,
      );

      expect(isolatedRotation).not.toBe(service);

      expect(
        isolated.get(RefreshTokenService),
      ).not.toBe(tokens);

      await expect(
        isolatedRotation.rotate(tokens.generate().token),
      ).rejects.toMatchObject({
        status: 401,
      });

      expect(
        isolatedDatabase.prisma.$transaction,
      ).toHaveBeenCalledTimes(1);

      expect(
        database.prisma.$transaction,
      ).not.toHaveBeenCalled();
    } finally {
      await isolated.close();
    }
  });
});
