import {
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  AccountLookupService,
} from '../account/account-lookup.service.js';

import type {
  AccountEmailRateLimitService,
} from '../rate-limit/account-email-rate-limit.service.js';

import type {
  PasswordResetDeliveryService,
} from '../email/password-reset-delivery.service.js';

import {
  ForgotPasswordWorkflowService,
} from './forgot-password-workflow.service.js';

const USER_ID =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const EMAIL = 'synthetic@example.test';

const PASSWORD_HASH = 'synthetic-password-hash';

const RESPONSE = {
  message:
    'If an eligible account exists, a password reset email will be sent.',
};

const WARNING =
  'Password reset email delivery could not be confirmed.';

const SENSITIVE =
  'synthetic@example.test synthetic-token synthetic-password';

function fixture() {
  const account = {
    id: USER_ID,
    passwordHash: PASSWORD_HASH,
    emailVerifiedAt: new Date(
      '2026-12-11T10:00:00.000Z',
    ),
  };

  const findForAuthentication =
    vi.fn().mockResolvedValue(account);

  const assertAllowed =
    vi.fn().mockResolvedValue(undefined);

  const deliver =
    vi.fn().mockResolvedValue({ kind: 'SENT' });

  const service = new ForgotPasswordWorkflowService(
    {
      findForAuthentication,
    } as unknown as AccountLookupService,
    {
      assertAllowed,
    } as unknown as AccountEmailRateLimitService,
    {
      deliver,
    } as unknown as PasswordResetDeliveryService,
  );

  return {
    service,
    account,
    findForAuthentication,
    assertAllowed,
    deliver,
    request: () => service.request(EMAIL),
  };
}

describe('ForgotPasswordWorkflowService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the approved generic response', async () => {
    const f = fixture();

    expect(await f.request()).toEqual(RESPONSE);
  });

  it('returns an immutable response with only the message field', async () => {
    const f = fixture();

    const result = await f.request();

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.keys(result)).toEqual(['message']);
  });

  it.each([
    EMAIL,
    'SYNTHETIC@EXAMPLE.TEST',
    '  synthetic@example.test  ',
    '  SYNTHETIC@Example.Test  ',
  ])('normalizes email input %#', async input => {
    const f = fixture();

    await expect(
      f.service.request(input),
    ).resolves.toEqual(RESPONSE);

    expect(f.findForAuthentication)
      .toHaveBeenCalledExactlyOnceWith(EMAIL);
  });

  it.each([
    null,
    undefined,
    '',
    ' ',
    123,
    {},
    [],
    true,
    'synthetic-user',
    'invalid-email',
    'a@',
    '@example.test',
    'a b@example.test',
    'a@example.test\\ninvalid',
    'a'.repeat(255) + '@example.test',
  ])('rejects invalid input without account lookup %#', async input => {
    const f = fixture();

    await expect(
      f.service.request(input),
    ).resolves.toEqual(RESPONSE);

    expect(f.findForAuthentication).not.toHaveBeenCalled();
    expect(f.assertAllowed).not.toHaveBeenCalled();
    expect(f.deliver).not.toHaveBeenCalled();
  });

  it('does not disclose unknown accounts', async () => {
    const f = fixture();

    f.findForAuthentication.mockResolvedValueOnce(null);

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(f.assertAllowed).not.toHaveBeenCalled();
    expect(f.deliver).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).not.toHaveBeenCalled();
  });

  it('enforces the forgot-password account rate limit', async () => {
    const f = fixture();

    await f.request();

    expect(f.assertAllowed)
      .toHaveBeenCalledExactlyOnceWith(
        'forgotPassword',
        USER_ID,
      );
  });

  it('normalizes the trusted account identifier', async () => {
    const f = fixture();

    f.findForAuthentication.mockResolvedValueOnce({
      ...f.account,
      id: USER_ID.toUpperCase(),
    });

    await f.request();

    expect(f.assertAllowed)
      .toHaveBeenCalledExactlyOnceWith(
        'forgotPassword',
        USER_ID,
      );

    expect(f.deliver)
      .toHaveBeenCalledExactlyOnceWith(USER_ID);
  });

  it('performs lookup, rate limiting and delivery in order', async () => {
    const f = fixture();

    await f.request();

    expect(
      f.findForAuthentication.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.assertAllowed.mock.invocationCallOrder[0],
    );

    expect(
      f.assertAllowed.mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.deliver.mock.invocationCallOrder[0],
    );
  });

  it('passes only the trusted account ID to delivery', async () => {
    const f = fixture();

    await f.request();

    expect(f.deliver)
      .toHaveBeenCalledExactlyOnceWith(USER_ID);
  });

  it.each([
    null,
    undefined,
    '',
    'invalid-id',
    123,
  ])('rejects corrupt account identifiers %#', async id => {
    const f = fixture();

    f.findForAuthentication.mockResolvedValueOnce({
      ...f.account,
      id,
    });

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(f.assertAllowed).not.toHaveBeenCalled();
    expect(f.deliver).not.toHaveBeenCalled();

    expect(Logger.prototype.warn)
      .toHaveBeenCalledExactlyOnceWith(WARNING);
  });

  it('does not issue reset tokens for Google-only accounts', async () => {
    const f = fixture();

    f.findForAuthentication.mockResolvedValueOnce({
      ...f.account,
      passwordHash: null,
    });

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(f.assertAllowed)
      .toHaveBeenCalledExactlyOnceWith(
        'forgotPassword',
        USER_ID,
      );

    expect(f.deliver).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).not.toHaveBeenCalled();
  });

  it('allows recovery for unverified password-backed accounts', async () => {
    const f = fixture();

    f.findForAuthentication.mockResolvedValueOnce({
      ...f.account,
      emailVerifiedAt: null,
    });

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(f.deliver)
      .toHaveBeenCalledExactlyOnceWith(USER_ID);
  });

  it.each([
    undefined,
    '',
    123,
    {},
    [],
    false,
  ])('rejects corrupt password credential metadata %#', async passwordHash => {
    const f = fixture();

    f.findForAuthentication.mockResolvedValueOnce({
      ...f.account,
      passwordHash,
    });

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(f.deliver).not.toHaveBeenCalled();

    expect(Logger.prototype.warn)
      .toHaveBeenCalledExactlyOnceWith(WARNING);
  });

  it('conceals account-specific throttling', async () => {
    const f = fixture();

    f.assertAllowed.mockRejectedValueOnce(
      new HttpException(
        SENSITIVE,
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(f.deliver).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).not.toHaveBeenCalled();
  });

  it.each([
    new Error(SENSITIVE),
    new HttpException(SENSITIVE, 503),
    SENSITIVE,
    null,
    undefined,
  ])('fails closed on rate limiter failures %#', async error => {
    const f = fixture();

    f.assertAllowed.mockRejectedValueOnce(error);

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(f.deliver).not.toHaveBeenCalled();

    expect(Logger.prototype.warn)
      .toHaveBeenCalledExactlyOnceWith(WARNING);
  });

  it.each([
    new Error(SENSITIVE),
    SENSITIVE,
    null,
    undefined,
  ])('conceals account lookup failures %#', async error => {
    const f = fixture();

    f.findForAuthentication.mockRejectedValueOnce(error);

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(f.assertAllowed).not.toHaveBeenCalled();
    expect(f.deliver).not.toHaveBeenCalled();

    expect(Logger.prototype.warn)
      .toHaveBeenCalledExactlyOnceWith(WARNING);
  });

  it.each([
    'SENT',
    'NOT_ELIGIBLE',
    'COOLDOWN',
  ])('conceals normal delivery outcome %s', async kind => {
    const f = fixture();

    f.deliver.mockResolvedValueOnce({ kind });

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(Logger.prototype.warn).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'DELIVERY_FAILED' },
    { kind: 'UNEXPECTED' },
    {},
    null,
    undefined,
  ])('conceals unsuccessful delivery outcome %#', async outcome => {
    const f = fixture();

    f.deliver.mockResolvedValueOnce(outcome);

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(Logger.prototype.warn)
      .toHaveBeenCalledExactlyOnceWith(WARNING);
  });

  it.each([
    new Error(SENSITIVE),
    new HttpException(SENSITIVE, 503),
    SENSITIVE,
    null,
    undefined,
  ])('sanitizes rejected delivery errors %#', async error => {
    const f = fixture();

    f.deliver.mockRejectedValueOnce(error);

    await expect(f.request()).resolves.toEqual(RESPONSE);

    expect(Logger.prototype.warn)
      .toHaveBeenCalledExactlyOnceWith(WARNING);

    expect(f.deliver).toHaveBeenCalledTimes(1);
  });

  it('preserves the generic response when logging fails', async () => {
    const f = fixture();

    vi.mocked(Logger.prototype.warn)
      .mockImplementationOnce(() => {
        throw new Error(SENSITIVE);
      });

    f.deliver.mockRejectedValueOnce(
      new Error(SENSITIVE),
    );

    await expect(f.request()).resolves.toEqual(RESPONSE);
  });

  it('does not return sensitive account or delivery metadata', async () => {
    const f = fixture();

    f.deliver.mockResolvedValueOnce({
      kind: 'SENT',
      token: 'synthetic-token',
      email: EMAIL,
      userId: USER_ID,
      passwordHash: PASSWORD_HASH,
    });

    const result = await f.request();
    const serialized = JSON.stringify(result);

    expect(result).toEqual(RESPONSE);
    expect(serialized).not.toContain(EMAIL);
    expect(serialized).not.toContain(USER_ID);
    expect(serialized).not.toContain(PASSWORD_HASH);
    expect(serialized).not.toContain('synthetic-token');
  });

  it('returns the identical response for existing and unknown accounts', async () => {
    const f = fixture();

    const existing = await f.request();

    f.findForAuthentication.mockResolvedValueOnce(null);

    const unknown = await f.request();

    expect(existing).toBe(unknown);
  });

  it('does not mutate account metadata', async () => {
    const f = fixture();

    const snapshot = { ...f.account };

    Object.freeze(f.account);

    await f.request();

    expect(f.account).toEqual(snapshot);
  });

  it('waits for delivery completion under the current internal contract', async () => {
    const f = fixture();

    let resolveDelivery!: (
      result: { kind: string },
    ) => void;

    f.deliver.mockReturnValueOnce(
      new Promise<{ kind: string }>(resolve => {
        resolveDelivery = resolve;
      }),
    );

    let settled = false;

    const request = f.request();

    const observation = request.then(() => {
      settled = true;
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(f.deliver).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    resolveDelivery({ kind: 'SENT' });

    await expect(request).resolves.toEqual(RESPONSE);
    await observation;

    expect(settled).toBe(true);
  });
});
