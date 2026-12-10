import {
  HttpException,
} from '@nestjs/common';

import {
  Test,
  type TestingModule,
} from '@nestjs/testing';

import {
  getStorageToken,
} from '@nestjs/throttler';

import type {
  ThrottlerStorage,
} from '@nestjs/throttler';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AuthRateLimitModule,
} from './auth-rate-limit.module.js';

import {
  AccountEmailRateLimitService,
} from './account-email-rate-limit.service.js';

import {
  SessionRefreshRateLimitService,
} from './session-refresh-rate-limit.service.js';

const USER_A =
  'abcdef12-1111-4111-8111-111111111111';

const USER_B =
  'abcdef12-2222-4222-8222-222222222222';

const CONSUMER = Symbol('EMAIL_LIMITER_CONSUMER');

describe('Account email rate-limit module integration', () => {
  let module: TestingModule;

  let service: AccountEmailRateLimitService;

  let storage: ThrottlerStorage;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      imports: [AuthRateLimitModule],
      providers: [
        {
          provide: CONSUMER,
          inject: [AccountEmailRateLimitService],
          useFactory: (
            limiter: AccountEmailRateLimitService,
          ) => limiter,
        },
      ],
    }).compile();

    await module.init();

    service = module.get(
      AccountEmailRateLimitService,
    );

    storage = module.get<ThrottlerStorage>(
      getStorageToken(),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();

    if (module) {
      await module.close();
    }
  });

  it('resolves the account email limiter', () => {
    expect(service).toBeInstanceOf(
      AccountEmailRateLimitService,
    );
  });

  it('preserves the existing refresh limiter', () => {
    expect(
      module.get(SessionRefreshRateLimitService),
    ).toBeInstanceOf(
      SessionRefreshRateLimitService,
    );
  });

  it('exports the email limiter to consuming modules', () => {
    expect(module.get(CONSUMER)).toBe(service);
  });

  it('resolves a singleton email limiter', () => {
    expect(
      module.get(AccountEmailRateLimitService),
    ).toBe(service);
  });

  it('injects the registered throttler storage', async () => {
    const increment = vi.spyOn(storage, 'increment');

    await service.assertAllowed(
      'verifyEmail',
      USER_A,
    );

    expect(increment).toHaveBeenCalledExactlyOnceWith(
      `auth-email-verify-account:${USER_A}`,
      900000,
      10,
      0,
      'auth-email-verify-account',
    );
  });

  it('shares the storage instance with the refresh limiter', () => {
    const refresh = module.get(
      SessionRefreshRateLimitService,
    );

    // Verify the actual injected dependency without
    // changing either production service.
    expect(
      Object.values(service),
    ).toContain(storage);

    expect(
      Object.values(refresh),
    ).toContain(storage);
  });

  it('enforces the resend limit through the module', async () => {
    for (let i = 0; i < 3; i++) {
      await service.assertAllowed(
        'resendVerification',
        USER_A,
      );
    }

    const error = await service.assertAllowed(
      'resendVerification',
      USER_A,
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(HttpException);

    expect(
      (error as HttpException).getStatus(),
    ).toBe(429);
  });

  it('enforces the verification limit through the module', async () => {
    for (let i = 0; i < 10; i++) {
      await service.assertAllowed(
        'verifyEmail',
        USER_A,
      );
    }

    const error = await service.assertAllowed(
      'verifyEmail',
      USER_A,
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(HttpException);

    expect(
      (error as HttpException).getStatus(),
    ).toBe(429);
  });

  it('preserves account and operation isolation', async () => {
    for (let i = 0; i < 3; i++) {
      await service.assertAllowed(
        'resendVerification',
        USER_A,
      );
    }

    await expect(
      service.assertAllowed(
        'resendVerification',
        USER_A,
      ),
    ).rejects.toBeInstanceOf(HttpException);

    await expect(
      service.assertAllowed(
        'resendVerification',
        USER_B,
      ),
    ).resolves.toBeUndefined();

    await expect(
      service.assertAllowed(
        'verifyEmail',
        USER_A,
      ),
    ).resolves.toBeUndefined();
  });

  it('shares counters with the consuming provider', async () => {
    const consumer =
      module.get<AccountEmailRateLimitService>(
        CONSUMER,
      );

    await service.assertAllowed(
      'resendVerification',
      USER_A,
    );

    await consumer.assertAllowed(
      'resendVerification',
      USER_A,
    );

    await service.assertAllowed(
      'resendVerification',
      USER_A,
    );

    const error = await consumer.assertAllowed(
      'resendVerification',
      USER_A,
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(HttpException);

    expect(
      (error as HttpException).getStatus(),
    ).toBe(429);
  });
});
