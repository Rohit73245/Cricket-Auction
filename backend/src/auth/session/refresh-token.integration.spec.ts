import 'reflect-metadata';

import {
  PrismaService,
} from '../../prisma.service.js';

import {
  AUTH_CONFIG,
} from '../../config/auth-config.module.js';


import {
  Inject,
  Injectable,
  Module,
  UnauthorizedException,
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
} from 'vitest';

import {
  createHash,
} from 'node:crypto';

import {
  SessionModule,
} from './session.module.js';

import {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  isCanonicalRefreshToken,
  isCanonicalRefreshTokenHash,
} from './refresh-token.policy.js';

@Injectable()
class FirstConsumer {
  constructor(
    @Inject(RefreshTokenService)
    readonly refreshTokens: RefreshTokenService,
  ) {}
}

@Injectable()
class SecondConsumer {
  constructor(
    @Inject(RefreshTokenService)
    readonly refreshTokens: RefreshTokenService,
  ) {}
}

@Module({
  imports: [
    SessionModule,
  ],
  providers: [
    FirstConsumer,
  ],
  exports: [
    FirstConsumer,
  ],
})
class FirstConsumerModule {}

@Module({
  imports: [
    SessionModule,
  ],
  providers: [
    SecondConsumer,
  ],
  exports: [
    SecondConsumer,
  ],
})
class SecondConsumerModule {}

describe('SessionModule refresh-token integration', () => {
  let testingModule: TestingModule;

  let service: RefreshTokenService;

  beforeEach(async () => {
    testingModule = await Test.createTestingModule({
      imports: [
        SessionModule,
        FirstConsumerModule,
        SecondConsumerModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(Object.freeze({}))
      .overrideProvider(AUTH_CONFIG)
      .useValue(Object.freeze({
        refreshTokenTtlSeconds: 2592000,
      }))
      .compile();

    await testingModule.init();

    service = testingModule.get(
      RefreshTokenService,
    );
  });

  afterEach(async () => {
    await testingModule?.close();
  });

  it('resolves the refresh-token service through NestJS', () => {
    expect(service).toBeInstanceOf(
      RefreshTokenService,
    );
  });

  it('registers the service inside SessionModule', () => {
    const registered = testingModule
      .select(SessionModule)
      .get(
        RefreshTokenService,
        { strict: true },
      );

    expect(registered).toBe(service);
  });

  it('exports the service to an importing module', () => {
    const consumer = testingModule.get(
      FirstConsumer,
    );

    expect(
      consumer.refreshTokens,
    ).toBe(service);
  });

  it('exports the service to multiple importing modules', () => {
    const first = testingModule.get(
      FirstConsumer,
    );

    const second = testingModule.get(
      SecondConsumer,
    );

    expect(
      first.refreshTokens,
    ).toBe(service);

    expect(
      second.refreshTokens,
    ).toBe(service);
  });

  it('reuses the same provider instance', () => {
    expect(
      testingModule.get(
        RefreshTokenService,
      ),
    ).toBe(service);

    expect(
      testingModule.get(
        RefreshTokenService,
      ),
    ).toBe(service);
  });

  it('generates canonical tokens through the injected service', () => {
    const generated = service.generate();

    expect(
      isCanonicalRefreshToken(
        generated.token,
      ),
    ).toBe(true);

    expect(
      isCanonicalRefreshTokenHash(
        generated.tokenHash,
      ),
    ).toBe(true);
  });

  it('generates the correct SHA-256 hash through dependency injection', () => {
    const generated = service.generate();

    const expected = createHash('sha256')
      .update(generated.token, 'utf8')
      .digest('hex');

    expect(
      generated.tokenHash,
    ).toBe(expected);
  });

  it('supports generation in one module and hashing in another', () => {
    const first = testingModule.get(
      FirstConsumer,
    );

    const second = testingModule.get(
      SecondConsumer,
    );

    const generated =
      first.refreshTokens.generate();

    expect(
      second.refreshTokens.hashPresentedToken(
        generated.token,
      ),
    ).toBe(generated.tokenHash);
  });

  it('preserves immutable generated results', () => {
    expect(
      Object.isFrozen(service.generate()),
    ).toBe(true);
  });

  it('rejects malformed tokens through the injected service', () => {
    expect(
      () => service.hashPresentedToken(''),
    ).toThrow(UnauthorizedException);
  });

  it('does not reuse generated tokens across consumers', () => {
    const first = testingModule.get(
      FirstConsumer,
    );

    const second = testingModule.get(
      SecondConsumer,
    );

    const tokens = new Set<string>();
    const hashes = new Set<string>();

    for (let index = 0; index < 100; index++) {
      const consumer =
        index % 2 === 0
          ? first
          : second;

      const generated =
        consumer.refreshTokens.generate();

      tokens.add(generated.token);
      hashes.add(generated.tokenHash);
    }

    expect(tokens.size).toBe(100);
    expect(hashes.size).toBe(100);
  });

  it('can initialize independently with isolated database and configuration overrides', async () => {
    const isolated = await Test.createTestingModule({
      imports: [
        SessionModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(Object.freeze({}))
      .overrideProvider(AUTH_CONFIG)
      .useValue(Object.freeze({
        refreshTokenTtlSeconds: 2592000,
      }))
      .compile();

    try {
      await isolated.init();

      const isolatedService = isolated.get(
        RefreshTokenService,
      );

      expect(isolatedService).toBeInstanceOf(
        RefreshTokenService,
      );

      expect(isolatedService).not.toBe(service);

      const generated =
        isolatedService.generate();

      expect(
        isolatedService.hashPresentedToken(
          generated.token,
        ),
      ).toBe(generated.tokenHash);
    } finally {
      await isolated.close();
    }
  });
});
