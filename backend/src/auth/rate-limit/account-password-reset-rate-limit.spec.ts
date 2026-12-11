import 'reflect-metadata';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  ThrottlerStorage,
} from '@nestjs/throttler';

import {
  AccountEmailRateLimitService,
} from './account-email-rate-limit.service.js';

const USER_A = '12345678-1234-4234-8234-123456789abc';
const USER_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const POLICIES = [
  {
    operation: 'forgotPassword',
    limit: 3,
    namespace: 'auth-password-forgot-account',
  },
  {
    operation: 'resetPassword',
    limit: 5,
    namespace: 'auth-password-reset-account',
  },
] as const;

describe('Password reset account rate limiting', () => {
  function fixture() {
    const increment = vi.fn().mockResolvedValue({
      totalHits: 1,
      isBlocked: false,
      timeToExpire: 900,
      timeToBlockExpire: 0,
    });

    const storage = {
      increment,
    } as unknown as ThrottlerStorage;

    const service = new AccountEmailRateLimitService(storage);

    return { service, increment };
  }

  describe.each(POLICIES)(
    '$operation',
    ({ operation, limit, namespace }) => {
      it('uses the exact approved account policy', async () => {
        const f = fixture();

        await f.service.assertAllowed(operation, USER_A);

        expect(f.increment).toHaveBeenCalledExactlyOnceWith(
          `${namespace}:${USER_A}`,
          900000,
          limit,
          0,
          namespace,
        );
      });

      it('normalizes UUID casing', async () => {
        const f = fixture();

        await f.service.assertAllowed(
          operation,
          USER_A.toUpperCase(),
        );

        expect(f.increment).toHaveBeenCalledWith(
          `${namespace}:${USER_A}`,
          900000,
          limit,
          0,
          namespace,
        );
      });

      it('accepts all permitted request counts', async () => {
        const f = fixture();

        for (let hits = 1; hits <= limit; hits++) {
          f.increment.mockResolvedValueOnce({
            totalHits: hits,
            isBlocked: false,
          });

          await expect(
            f.service.assertAllowed(operation, USER_A),
          ).resolves.toBeUndefined();
        }

        expect(f.increment).toHaveBeenCalledTimes(limit);
      });

      it('rejects the first excessive request', async () => {
        const f = fixture();

        f.increment.mockResolvedValueOnce({
          totalHits: limit + 1,
          isBlocked: true,
        });

        await expect(
          f.service.assertAllowed(operation, USER_A),
        ).rejects.toMatchObject({ status: 429 });
      });

      it.each([
        null,
        undefined,
        '',
        'invalid',
        'someone@example.invalid',
        123,
        {},
        [],
      ])('rejects untrusted account identifiers', async value => {
        const f = fixture();

        await expect(
          f.service.assertAllowed(operation, value),
        ).rejects.toMatchObject({ status: 503 });

        expect(f.increment).not.toHaveBeenCalled();
      });

      it('sanitizes storage failures', async () => {
        const f = fixture();

        f.increment.mockRejectedValueOnce(
          new Error('synthetic-sensitive-storage-detail'),
        );

        await expect(
          f.service.assertAllowed(operation, USER_A),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Authentication temporarily unavailable. Please try again.',
        });
      });

      it.each([
        null,
        undefined,
        {},
        { totalHits: 0, isBlocked: false },
        { totalHits: -1, isBlocked: false },
        { totalHits: NaN, isBlocked: false },
        { totalHits: 1.5, isBlocked: false },
        { totalHits: 1, isBlocked: true },
        { totalHits: 1, isBlocked: 'false' },
      ])('fails closed on malformed storage results', async value => {
        const f = fixture();

        f.increment.mockResolvedValueOnce(value);

        await expect(
          f.service.assertAllowed(operation, USER_A),
        ).rejects.toMatchObject({ status: 503 });
      });

      it('rejects inconsistent over-limit storage results', async () => {
        const f = fixture();

        f.increment.mockResolvedValueOnce({
          totalHits: limit + 1,
          isBlocked: false,
        });

        await expect(
          f.service.assertAllowed(operation, USER_A),
        ).rejects.toMatchObject({ status: 503 });
      });
    },
  );

  it('uses independent keys for all four operations', async () => {
    const f = fixture();

    await f.service.assertAllowed('verifyEmail', USER_A);
    await f.service.assertAllowed('resendVerification', USER_A);
    await f.service.assertAllowed('forgotPassword', USER_A);
    await f.service.assertAllowed('resetPassword', USER_A);

    const keys = f.increment.mock.calls.map(call => call[0]);

    expect(keys).toEqual([
      `auth-email-verify-account:${USER_A}`,
      `auth-email-resend-account:${USER_A}`,
      `auth-password-forgot-account:${USER_A}`,
      `auth-password-reset-account:${USER_A}`,
    ]);

    expect(new Set(keys).size).toBe(4);
  });

  it('isolates different account identifiers', async () => {
    const f = fixture();

    await f.service.assertAllowed('resetPassword', USER_A);
    await f.service.assertAllowed('resetPassword', USER_B);

    expect(f.increment.mock.calls[0][0]).not.toBe(
      f.increment.mock.calls[1][0],
    );
  });
});
