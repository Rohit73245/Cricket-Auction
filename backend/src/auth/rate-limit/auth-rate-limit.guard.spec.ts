import 'reflect-metadata';

import {
  BadRequestException,
  InternalServerErrorException,
  type ExecutionContext,
} from '@nestjs/common';

import { Reflector } from '@nestjs/core';

import {
  ThrottlerGuard,
  type ThrottlerStorage,
} from '@nestjs/throttler';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AuthRateLimitGuard,
} from './auth-rate-limit.guard.js';

import {
  createAuthRateLimitOptions,
} from './auth-rate-limit.config.js';

class TestableAuthRateLimitGuard
  extends AuthRateLimitGuard {
  track(
    request: Record<string, unknown>,
  ): Promise<string> {
    return this.getTracker(request);
  }
}

function createGuard() {
  const storage = {
    increment: vi.fn(),
  } as unknown as ThrottlerStorage;

  return new TestableAuthRateLimitGuard(
    createAuthRateLimitOptions(),
    storage,
    new Reflector(),
  );
}

function makeContext(
  type: string,
): ExecutionContext {
  return {
    getType: () => type,
  } as unknown as ExecutionContext;
}

function spyOnParentTracker() {
  const prototype =
    ThrottlerGuard.prototype as unknown as {
      getTracker(
        request: Record<string, unknown>,
      ): Promise<string>;
    };

  return vi.spyOn(
    prototype,
    'getTracker',
  ).mockResolvedValue('normalized-client');
}

describe('Authentication rate limit guard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Invalid client IP addresses', () => {
    it.each([
      undefined,
      null,
      '',
      ' ',
      123,
      true,
      {},
      [],
      'localhost',
      '999.1.1.1',
      '127.0.0.1:3000',
      '127.0.0.1, 192.0.2.1',
      ' 127.0.0.1',
      '2001:db8:::1',
      'not-an-ip',
    ])(
      'rejects invalid client IP: %s',
      async (ip) => {
        const parent = spyOnParentTracker();

        const guard = createGuard();

        const result = guard.track({ ip });

        await expect(result).rejects.toBeInstanceOf(
          BadRequestException,
        );

        await expect(result).rejects.toThrow(
          'Invalid client network address.',
        );

        expect(parent).not.toHaveBeenCalled();
      },
    );
  });

  describe('Valid client IP addresses', () => {
    it.each([
      '127.0.0.1',
      '192.0.2.10',
      '203.0.113.25',
      '::1',
      '2001:db8:1234:5678::1',
      '::ffff:192.0.2.10',
    ])(
      'delegates valid client IP %s',
      async (ip) => {
        const parent = spyOnParentTracker();

        const guard = createGuard();

        const request = {
          ip,
          headers: {
            'x-forwarded-for': '198.51.100.20',
            'x-real-ip': '198.51.100.21',
          },
        };

        await expect(
          guard.track(request),
        ).resolves.toBe('normalized-client');

        expect(parent).toHaveBeenCalledTimes(1);

        expect(parent).toHaveBeenCalledWith(
          request,
        );
      },
    );
  });

  describe('Request context validation', () => {
    it.each([
      'ws',
      'rpc',
      'graphql',
    ])(
      'rejects unsupported context %s',
      async (type) => {
        const parent = vi.spyOn(
          ThrottlerGuard.prototype,
          'canActivate',
        ).mockResolvedValue(true);

        const guard = createGuard();

        const result = guard.canActivate(
          makeContext(type),
        );

        await expect(result).rejects.toBeInstanceOf(
          InternalServerErrorException,
        );

        await expect(result).rejects.toThrow(
          'Invalid authentication request context.',
        );

        expect(parent).not.toHaveBeenCalled();
      },
    );

    it.each([true, false])(
      'preserves the parent HTTP guard result %s',
      async (allowed) => {
        const parent = vi.spyOn(
          ThrottlerGuard.prototype,
          'canActivate',
        ).mockResolvedValue(allowed);

        const guard = createGuard();

        const context = makeContext('http');

        await expect(
          guard.canActivate(context),
        ).resolves.toBe(allowed);

        expect(parent).toHaveBeenCalledTimes(1);

        expect(parent).toHaveBeenCalledWith(
          context,
        );
      },
    );
  });
});
