import 'reflect-metadata';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  HttpException,
  HttpStatus,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import type {
  AccountLookupService,
} from '../account/account-lookup.service.js';

import type {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import type {
  EmailVerificationDeliveryService,
} from '../email/email-verification-delivery.service.js';

import {
  RESEND_VERIFICATION_RESPONSE,
  ResendVerificationWorkflowService,
} from './resend-verification-workflow.service.js';

const USER_ID = '12345678-1234-4234-8234-123456789abc';
const EMAIL = 'player@example.com';

const ACCOUNT = {
  id: USER_ID,
  passwordHash: 'synthetic-private-password-hash',
  emailVerifiedAt: null,
};

const EXPECTED = {
  message:
    'If an eligible account exists, a verification email will be sent.',
};

function fixture() {
  const accounts = {
    findForAuthentication: vi.fn().mockResolvedValue(ACCOUNT),
  };

  const rateLimit = {
    assertAllowed: vi.fn().mockResolvedValue(undefined),
  };

  const delivery = {
    deliver: vi.fn().mockResolvedValue({ kind: 'SENT' }),
  };

  const warn = vi.spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);

  const workflow = new ResendVerificationWorkflowService(
    accounts as unknown as AccountLookupService,
    rateLimit as unknown as AccountEmailRateLimitService,
    delivery as unknown as EmailVerificationDeliveryService,
  );

  return { accounts, rateLimit, delivery, warn, workflow };
}

describe('ResendVerificationWorkflowService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the exact immutable generic response', async () => {
    const f = fixture();
    const result = await f.workflow.resend(EMAIL);

    expect(result).toStrictEqual(EXPECTED);
    expect(result).toBe(RESEND_VERIFICATION_RESPONSE);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.keys(result)).toEqual(['message']);
  });

  it.each([
    EMAIL,
    'PLAYER@EXAMPLE.COM',
    '  player@example.com  ',
    '  Player@Example.COM  ',
  ])('normalizes valid email input: %s', async (email) => {
    const f = fixture();

    expect(await f.workflow.resend(email)).toStrictEqual(EXPECTED);

    expect(f.accounts.findForAuthentication)
      .toHaveBeenCalledExactlyOnceWith(EMAIL);

    expect(f.rateLimit.assertAllowed)
      .toHaveBeenCalledExactlyOnceWith(
        'resendVerification', USER_ID,
      );

    expect(f.delivery.deliver)
      .toHaveBeenCalledExactlyOnceWith(USER_ID);

    expect(f.warn).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    false,
    123,
    {},
    [],
    '',
    '   ',
    'player',
    'player@',
    '@example.com',
    'player@example',
    'player@example.com\\n',
    'player@example.com\\r',
    'player example@example.com',
    'Player <player@example.com>',
    '"player"@example.com',
    'player@example.com,other@example.com',
    'a'.repeat(255) + '@example.com',
  ])('rejects invalid input without side effects: %j', async (input) => {
    const f = fixture();

    expect(await f.workflow.resend(input)).toStrictEqual(EXPECTED);

    expect(f.accounts.findForAuthentication).not.toHaveBeenCalled();
    expect(f.rateLimit.assertAllowed).not.toHaveBeenCalled();
    expect(f.delivery.deliver).not.toHaveBeenCalled();
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('does not send or allocate account limits for unknown accounts', async () => {
    const f = fixture();
    f.accounts.findForAuthentication.mockResolvedValue(null);

    expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);

    expect(f.rateLimit.assertAllowed).not.toHaveBeenCalled();
    expect(f.delivery.deliver).not.toHaveBeenCalled();
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('counts verified account requests without sending email', async () => {
    const f = fixture();

    f.accounts.findForAuthentication.mockResolvedValue({
      ...ACCOUNT,
      emailVerifiedAt: new Date(),
    });

    expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);

    expect(f.rateLimit.assertAllowed)
      .toHaveBeenCalledExactlyOnceWith(
        'resendVerification', USER_ID,
      );

    expect(f.delivery.deliver).not.toHaveBeenCalled();
    expect(f.warn).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    '',
    'invalid-id',
    123,
    {},
  ])('fails closed for invalid account identity: %j', async (id) => {
    const f = fixture();

    f.accounts.findForAuthentication.mockResolvedValue({
      ...ACCOUNT, id,
    });

    expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);

    expect(f.rateLimit.assertAllowed).not.toHaveBeenCalled();
    expect(f.delivery.deliver).not.toHaveBeenCalled();

    expect(f.warn).toHaveBeenCalledExactlyOnceWith(
      'Verification resend could not be confirmed.',
    );
  });

  it('enforces lookup then account limit then delivery ordering', async () => {
    const f = fixture();

    await f.workflow.resend(EMAIL);

    expect(f.accounts.findForAuthentication.mock.invocationCallOrder[0])
      .toBeLessThan(f.rateLimit.assertAllowed.mock.invocationCallOrder[0]);

    expect(f.rateLimit.assertAllowed.mock.invocationCallOrder[0])
      .toBeLessThan(f.delivery.deliver.mock.invocationCallOrder[0]);
  });

  it.each([null, new Date()])(
    'preserves generic responses for throttled accounts: %j',
    async (emailVerifiedAt) => {
      const f = fixture();

      f.accounts.findForAuthentication.mockResolvedValue({
        ...ACCOUNT, emailVerifiedAt,
      });

      f.rateLimit.assertAllowed.mockRejectedValue(
        new HttpException('private throttle detail', 429),
      );

      expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);

      expect(f.delivery.deliver).not.toHaveBeenCalled();
      expect(f.warn).not.toHaveBeenCalled();
    },
  );

  it.each([
    new Error('private storage detail'),
    new ServiceUnavailableException('private storage failure'),
    new HttpException('private error', HttpStatus.BAD_REQUEST),
    'private rejection',
    null,
  ])('fails closed on rate limiter failure: %j', async (error) => {
    const f = fixture();

    f.rateLimit.assertAllowed.mockRejectedValue(error);

    expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);

    expect(f.delivery.deliver).not.toHaveBeenCalled();

    expect(f.warn).toHaveBeenCalledExactlyOnceWith(
      'Verification resend could not be confirmed.',
    );
  });

  it.each([
    'SENT',
    'COOLDOWN',
    'NOT_ELIGIBLE',
    'DELIVERY_FAILED',
  ])('never exposes internal delivery outcome: %s', async (kind) => {
    const f = fixture();

    f.delivery.deliver.mockResolvedValue({ kind });

    const result = await f.workflow.resend(EMAIL);

    expect(result).toStrictEqual(EXPECTED);

    expect(f.rateLimit.assertAllowed).toHaveBeenCalledOnce();
    expect(f.delivery.deliver).toHaveBeenCalledOnce();

    if (kind === 'DELIVERY_FAILED') {
      expect(f.warn).toHaveBeenCalledExactlyOnceWith(
        'Verification resend could not be confirmed.',
      );
    } else {
      expect(f.warn).not.toHaveBeenCalled();
    }
  });

  it.each([
    null,
    undefined,
    {},
    { kind: 'UNEXPECTED' },
  ])('sanitizes unexpected delivery results: %j', async (result) => {
    const f = fixture();

    f.delivery.deliver.mockResolvedValue(result);

    expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);

    expect(f.warn).toHaveBeenCalledExactlyOnceWith(
      'Verification resend could not be confirmed.',
    );
  });

  it.each([
    new Error('private database error'),
    new ServiceUnavailableException('private account detail'),
    'private rejection',
    null,
  ])('sanitizes lookup failures: %j', async (error) => {
    const f = fixture();

    f.accounts.findForAuthentication.mockRejectedValue(error);

    expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);

    expect(f.rateLimit.assertAllowed).not.toHaveBeenCalled();
    expect(f.delivery.deliver).not.toHaveBeenCalled();

    expect(f.warn).toHaveBeenCalledExactlyOnceWith(
      'Verification resend could not be confirmed.',
    );
  });

  it.each([
    new Error('private SMTP error'),
    new ServiceUnavailableException('private issuance detail'),
    'private rejection',
    null,
  ])('sanitizes delivery failures: %j', async (error) => {
    const f = fixture();

    f.delivery.deliver.mockRejectedValue(error);

    expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);

    expect(f.warn).toHaveBeenCalledExactlyOnceWith(
      'Verification resend could not be confirmed.',
    );
  });

  it('does not expose credentials or account identifiers', async () => {
    const f = fixture();

    f.delivery.deliver.mockResolvedValue({
      kind: 'DELIVERY_FAILED',
      token: 'synthetic-private-token',
      email: EMAIL,
      userId: USER_ID,
    });

    const result = await f.workflow.resend(EMAIL);

    const visible = JSON.stringify([
      result,
      f.warn.mock.calls,
    ]);

    for (const secret of [
      EMAIL,
      USER_ID,
      ACCOUNT.passwordHash,
      'synthetic-private-token',
      'DELIVERY_FAILED',
    ]) {
      expect(visible).not.toContain(secret);
    }
  });

  it('preserves generic response when logging fails', async () => {
    const f = fixture();

    f.warn.mockImplementation(() => {
      throw new Error('logging failure');
    });

    f.delivery.deliver.mockRejectedValue(
      new Error('delivery failure'),
    );

    expect(await f.workflow.resend(EMAIL)).toStrictEqual(EXPECTED);
  });

  it('does not bypass the limiter on repeated requests', async () => {
    const f = fixture();

    f.rateLimit.assertAllowed
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new HttpException('blocked', 429));

    const results = await Promise.all(
      Array.from({ length: 10 }, () => f.workflow.resend(EMAIL)),
    );

    expect(results).toEqual(
      Array.from({ length: 10 }, () => EXPECTED),
    );

    expect(f.rateLimit.assertAllowed).toHaveBeenCalledTimes(10);
    expect(f.delivery.deliver).toHaveBeenCalledTimes(3);
  });

  it('does not attempt delivery before the limiter resolves', async () => {
    const f = fixture();

    let release!: () => void;

    f.rateLimit.assertAllowed.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    const pending = f.workflow.resend(EMAIL);

    await Promise.resolve();

    expect(f.rateLimit.assertAllowed).toHaveBeenCalledOnce();
    expect(f.delivery.deliver).not.toHaveBeenCalled();

    release();

    expect(await pending).toStrictEqual(EXPECTED);
    expect(f.delivery.deliver).toHaveBeenCalledOnce();
  });
});
