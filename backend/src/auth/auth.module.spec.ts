import 'reflect-metadata';

import { Test } from '@nestjs/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthModule } from './auth.module.js';

import { Module } from '@nestjs/common';

import {
  SessionModule,
} from './session/session.module.js';

import {
  SessionRotationService,
} from './session/session-rotation.service.js';

import {
  PrismaService,
} from '../prisma.service.js';




import {
  AuthRateLimitModule,
} from './rate-limit/auth-rate-limit.module.js';

import {
  getStorageToken,
} from '@nestjs/throttler';

import type {
  ThrottlerStorage,
} from '@nestjs/throttler';

import {
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  SessionRefreshRateLimitService,
} from './rate-limit/session-refresh-rate-limit.service.js';


import {
  AUTH_CONFIG,
  AuthConfigModule,
} from '../config/auth-config.module.js';

import {
  AuthConfigurationError,
  type AuthConfig,
} from '../config/auth.config.js';

const AUTH_LIMITER_CONSUMER = Symbol('AUTH_LIMITER_CONSUMER');
const SESSION_ROTATION_CONSUMER = Symbol('SESSION_ROTATION_CONSUMER');

@Module({
  imports: [AuthModule],
  providers: [
    {
      provide: AUTH_LIMITER_CONSUMER,
      inject: [SessionRefreshRateLimitService],
      useFactory: (limiter: SessionRefreshRateLimitService) => limiter,
    },
  ],
  exports: [AUTH_LIMITER_CONSUMER],
})
class AuthLimiterConsumerModule {}

@Module({
  imports: [SessionModule],
  providers: [
    {
      provide: SESSION_ROTATION_CONSUMER,
      inject: [SessionRotationService],
      useFactory: (rotation: SessionRotationService) => rotation,
    },
  ],
  exports: [SESSION_ROTATION_CONSUMER],
})
class SessionRotationConsumerModule {}

const TEST_SECRET =
  'a92c5e71f803d6b419ce027ab584f3d6' +
  'e7148b2c903fa65d17bc084e6a293f51' +
  '38d7a901c5e24fb6830da759e14c62b8' +
  'f5069d3a7b12e84c95af360d2e718bc4';

describe('Authentication module initialization', () => {
  beforeEach(() => {
    const keys = [
      'NODE_ENV',
      'PORT',
      'FRONTEND_URL',
      'AUTH_JWT_SECRET',
      'AUTH_JWT_ISSUER',
      'AUTH_JWT_AUDIENCE',
      'AUTH_ACCESS_TOKEN_TTL_SECONDS',
      'AUTH_REFRESH_TOKEN_TTL_SECONDS',
      'AUTH_EMAIL_VERIFICATION_TTL_SECONDS',
      'AUTH_PASSWORD_RESET_TTL_SECONDS',
      'AUTH_COOKIE_SECURE',
      'GOOGLE_CLIENT_ID',
      'SMTP_HOST',
      'SMTP_PORT',
      'SMTP_SECURE',
      'SMTP_USER',
      'SMTP_PASSWORD',
      'MAIL_FROM',
    ];

    for (const key of keys) {
      vi.stubEnv(key, undefined);
    }

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('AUTH_JWT_SECRET', TEST_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('initializes with its configuration dependency', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthModule],
    }).compile();

    try {
      await module.init();

      expect(module.get(AuthModule)).toBeInstanceOf(
        AuthModule,
      );

      const config = module
        .select(AuthConfigModule)
        .get<AuthConfig>(
          AUTH_CONFIG,
          { strict: true },
        );

      expect(config.environment).toBe('test');
      expect(config.jwt.secret).toBe(TEST_SECRET);
    } finally {
      await module.close();
    }
  });

  it('registers the session refresh limiter', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthModule],
    }).compile();

    try {
      const limiter = module
        .select(AuthRateLimitModule)
        .get(SessionRefreshRateLimitService, {
          strict: true,
        });

      expect(limiter).toBeInstanceOf(
        SessionRefreshRateLimitService,
      );

      expect(module.get(SessionRefreshRateLimitService))
        .toBe(limiter);
    } finally {
      await module.close();
    }
  });

  it('uses the registered shared throttler storage', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthModule],
    }).compile();

    try {
      const storage = module.get<ThrottlerStorage>(
        getStorageToken(),
      );

      const limiter = module.get(
        SessionRefreshRateLimitService,
      );

      const increment = vi.spyOn(storage, 'increment');

      const sessionId =
        'abcdef12-1111-4111-8111-111111111111';

      await limiter.assertAllowed(sessionId);

      expect(increment).toHaveBeenCalledExactlyOnceWith(
        `auth-refresh-session:${sessionId}`,
        60000,
        30,
        0,
        'auth-refresh-session',
      );
    } finally {
      await module.close();
    }
  });

  it('shares session counters while isolating other sessions', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthModule],
    }).compile();

    try {
      const storage = module.get<ThrottlerStorage>(
        getStorageToken(),
      );

      const limiter = module.get(
        SessionRefreshRateLimitService,
      );

      const sessionA =
        'abcdef12-1111-4111-8111-111111111111';

      const sessionB =
        'abcdef12-2222-4222-8222-222222222222';

      for (let i = 0; i < 29; i++) {
        await storage.increment(
          `auth-refresh-session:${sessionA}`,
          60000,
          30,
          0,
          'auth-refresh-session',
        );
      }

      await expect(
        limiter.assertAllowed(sessionA),
      ).resolves.toBeUndefined();

      const error = await limiter.assertAllowed(sessionA)
        .catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);

      await expect(
        limiter.assertAllowed(sessionB),
      ).resolves.toBeUndefined();
    } finally {
      await module.close();
    }
  });

  it('sanitizes failures from injected shared storage', async () => {
    const module = await Test.createTestingModule({
      imports: [AuthModule],
    }).compile();

    try {
      const storage = module.get<ThrottlerStorage>(
        getStorageToken(),
      );

      const limiter = module.get(
        SessionRefreshRateLimitService,
      );

      vi.spyOn(storage, 'increment').mockRejectedValue(
        new Error('Synthetic confidential storage failure'),
      );

      const error = await limiter.assertAllowed(
        'abcdef12-1111-4111-8111-111111111111',
      ).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(
        ServiceUnavailableException,
      );

      expect((error as HttpException).getStatus()).toBe(503);

      expect((error as Error).message).toBe(
        'Authentication temporarily unavailable. Please try again.',
      );
    } finally {
      await module.close();
    }
  });


  it('shares one limiter across authentication and session modules', async () => {
    const module = await Test.createTestingModule({
      imports: [
        AuthLimiterConsumerModule,
        SessionRotationConsumerModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();

    try {
      const limiter = module
        .select(AuthRateLimitModule)
        .get(SessionRefreshRateLimitService, {
          strict: true,
        });

      const authConsumer =
        module.get<SessionRefreshRateLimitService>(
          AUTH_LIMITER_CONSUMER,
        );

      const rotation =
        module.get<SessionRotationService>(
          SESSION_ROTATION_CONSUMER,
        );

      expect(authConsumer).toBe(limiter);

      expect(rotation).toBe(
        module.select(SessionModule).get(
          SessionRotationService,
          { strict: true },
        ),
      );

      expect(
        Reflect.get(rotation, 'refreshLimiter'),
      ).toBe(limiter);

      expect(
        module.get(SessionRefreshRateLimitService, {
          each: true,
        }),
      ).toEqual([limiter]);

      const storage = module.get<ThrottlerStorage>(
        getStorageToken(),
      );

      expect(
        module.get<ThrottlerStorage>(
          getStorageToken(),
          { each: true },
        ),
      ).toEqual([storage]);
    } finally {
      await module.close();
    }
  });

  it('preserves shared session allowance across module consumers', async () => {
    const module = await Test.createTestingModule({
      imports: [
        AuthLimiterConsumerModule,
        SessionRotationConsumerModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();

    try {
      const authLimiter =
        module.get<SessionRefreshRateLimitService>(
          AUTH_LIMITER_CONSUMER,
        );

      const rotation =
        module.get<SessionRotationService>(
          SESSION_ROTATION_CONSUMER,
        );

      const rotationLimiter = Reflect.get(
        rotation,
        'refreshLimiter',
      ) as SessionRefreshRateLimitService;

      const sessionId =
        'abcdef12-1111-4111-8111-111111111111';

      for (let i = 0; i < 29; i++) {
        await authLimiter.assertAllowed(sessionId);
      }

      await expect(
        rotationLimiter.assertAllowed(sessionId),
      ).resolves.toBeUndefined();

      await expect(
        authLimiter.assertAllowed(sessionId),
      ).rejects.toMatchObject({ status: 429 });

      await expect(
        rotationLimiter.assertAllowed(sessionId),
      ).rejects.toMatchObject({ status: 429 });

      await expect(
        rotationLimiter.assertAllowed(
          'abcdef12-2222-4222-8222-222222222222',
        ),
      ).resolves.toBeUndefined();
    } finally {
      await module.close();
    }
  });

  it('rejects initialization when configuration is invalid', async () => {
    vi.stubEnv('AUTH_JWT_SECRET', undefined);

    await expect(
      Test.createTestingModule({
        imports: [AuthModule],
      }).compile(),
    ).rejects.toBeInstanceOf(AuthConfigurationError);
  });
});
