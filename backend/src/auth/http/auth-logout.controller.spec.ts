import {
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { Request, Response } from 'express';

import {
  AuthLogoutController,
} from './auth-logout.controller.js';

import type {
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import type {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import type {
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import type {
  SessionCookieOwnershipService,
} from '../session/session-cookie-ownership.service.js';

const TOKEN =
  Buffer.alloc(32, 1).toString('base64url');

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const IDENTITY = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
});

function request(
  overrides: Partial<Request> = {},
): Request {
  return {
    body: undefined,
    query: {},
    headers: {
      authorization: 'Bearer header.payload.signature',
    },
    ...overrides,
  } as Request;
}

describe('AuthLogoutController', () => {
  const verifyAccessIdentity = vi.fn();
  const verifyRestrictedLogoutIdentity = vi.fn();
  const revokeSession = vi.fn();
  const clear = vi.fn();
  const read = vi.fn();
  const belongsToSession = vi.fn();

  const getHeader = vi.fn();
  const setHeader = vi.fn();
  const removeHeader = vi.fn();

  const response = {
    getHeader,
    setHeader,
    removeHeader,
  } as unknown as Response;

  const controller = new AuthLogoutController(
    {
      verifyAccessIdentity,
      verifyRestrictedLogoutIdentity,
    } as unknown as AuthenticatedSessionService,
    {
      revokeSession,
    } as unknown as SessionRevocationService,
    {
      clear,
      read,
    } as unknown as RefreshCookieService,
    {
      belongsToSession,
    } as unknown as SessionCookieOwnershipService,
  );

  beforeEach(() => {
    vi.resetAllMocks();

    verifyAccessIdentity.mockResolvedValue(IDENTITY);

    verifyRestrictedLogoutIdentity.mockRejectedValue(
      new UnauthorizedException(
        'Invalid authentication credentials.',
      ),
    );
    revokeSession.mockResolvedValue({
      kind: 'REVOKED',
    });

    read.mockReturnValue(TOKEN);
    belongsToSession.mockResolvedValue(true);
    getHeader.mockReturnValue(undefined);
  });

  function expectNoMutation(): void {
    expect(revokeSession).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(setHeader).not.toHaveBeenCalled();
    expect(removeHeader).not.toHaveBeenCalled();
  }

  it('revokes only the authenticated session', async () => {
    const input = request();

    await expect(
      controller.logout(input, response),
    ).resolves.toBeUndefined();

    expect(verifyAccessIdentity)
      .toHaveBeenCalledExactlyOnceWith(input);

    expect(revokeSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );

    expect(clear)
      .toHaveBeenCalledExactlyOnceWith(response);
  });

  it('verifies identity before revoking or clearing', async () => {
    await controller.logout(request(), response);

    expect(
      verifyAccessIdentity.mock.invocationCallOrder[0],
    ).toBeLessThan(
      revokeSession.mock.invocationCallOrder[0]!,
    );

    expect(
      revokeSession.mock.invocationCallOrder[0],
    ).toBeLessThan(
      clear.mock.invocationCallOrder[0]!,
    );
  });

  it('snapshots existing cookies before revocation', async () => {
    await controller.logout(request(), response);

    expect(getHeader)
      .toHaveBeenCalledExactlyOnceWith('Set-Cookie');

    expect(
      getHeader.mock.invocationCallOrder[0],
    ).toBeLessThan(
      revokeSession.mock.invocationCallOrder[0]!,
    );
  });

  it('waits for revocation before clearing the cookie', async () => {
    let finish!: () => void;

    revokeSession.mockReturnValueOnce(
      new Promise<void>(resolve => {
        finish = resolve;
      }),
    );

    const pending = controller.logout(
      request(),
      response,
    );

    await vi.waitFor(() => {
      expect(revokeSession).toHaveBeenCalledTimes(1);
    });

    expect(revokeSession).toHaveBeenCalledTimes(1);
    expect(clear).not.toHaveBeenCalled();

    finish();

    await expect(pending).resolves.toBeUndefined();

    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('supports repeated logout with a valid signed identity', async () => {
    await controller.logout(request(), response);
    await controller.logout(request(), response);

    expect(revokeSession.mock.calls).toEqual([
      [USER_ID, SESSION_ID],
      [USER_ID, SESSION_ID],
    ]);

    expect(clear).toHaveBeenCalledTimes(2);
  });

  it.each([
    null,
    [],
    '',
    'unexpected',
    123,
    true,
    { userId: USER_ID },
    { sessionId: SESSION_ID },
    { refreshToken: 'unexpected' },
    { accessToken: 'unexpected' },
    { unexpected: true },
    Object.create({ inherited: true }),
  ])('rejects invalid logout body %#', async body => {
    await expect(
      controller.logout(
        request({ body }),
        response,
      ),
    ).rejects.toMatchObject({ status: 400 });

    expect(verifyAccessIdentity).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it.each([
    {},
    Object.create(null),
    undefined,
  ])('accepts an empty parsed body %#', async body => {
    await expect(
      controller.logout(
        request({ body }),
        response,
      ),
    ).resolves.toBeUndefined();

    expect(revokeSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    { userId: USER_ID },
    { sessionId: SESSION_ID },
    { token: 'unexpected' },
    { unexpected: 'value' },
  ])('rejects logout query parameters %#', async query => {
    await expect(
      controller.logout(
        request({ query }),
        response,
      ),
    ).rejects.toMatchObject({ status: 400 });

    expect(verifyAccessIdentity).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it.each([
    { 'content-length': '2' },
    { 'content-length': '1' },
    { 'content-length': '00' },
    { 'content-length': 'invalid' },
    { 'transfer-encoding': 'chunked' },
    {
      'content-length': '0',
      'transfer-encoding': 'chunked',
    },
  ])('rejects unexpected request framing %#', async headers => {
    await expect(
      controller.logout(
        request({ headers }),
        response,
      ),
    ).rejects.toMatchObject({ status: 400 });

    expect(verifyAccessIdentity).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('accepts explicit zero content length', async () => {
    await expect(
      controller.logout(
        request({
          headers: { 'content-length': '0' },
        }),
        response,
      ),
    ).resolves.toBeUndefined();

    expect(revokeSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    new UnauthorizedException(
      'Invalid authentication credentials.',
    ),
    new ServiceUnavailableException(
      'Authentication temporarily unavailable. Please try again.',
    ),
  ])('preserves authentication rejection %#', async error => {
    verifyAccessIdentity.mockRejectedValueOnce(error);

    if (error instanceof UnauthorizedException) {
      verifyRestrictedLogoutIdentity.mockRejectedValueOnce(error);
    }

    await expect(
      controller.logout(request(), response),
    ).rejects.toBe(error);

    if (error instanceof UnauthorizedException) {
      expect(verifyRestrictedLogoutIdentity)
        .toHaveBeenCalledTimes(1);
    } else {
      expect(verifyRestrictedLogoutIdentity)
        .not.toHaveBeenCalled();
    }

    expect(getHeader).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('does not revoke if cookie header inspection fails', async () => {
    getHeader.mockImplementationOnce(() => {
      throw new Error('private-header-error');
    });

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expectNoMutation();
  });

  it('does not clear cookies if revocation fails', async () => {
    revokeSession.mockRejectedValueOnce(
      new Error('private-database-error'),
    );

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expect(clear).not.toHaveBeenCalled();
    expect(setHeader).not.toHaveBeenCalled();
    expect(removeHeader).not.toHaveBeenCalled();
  });

  it('removes partially issued cookie headers on clearing failure', async () => {
    clear.mockImplementationOnce(() => {
      throw new Error('private-cookie-error');
    });

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expect(removeHeader)
      .toHaveBeenCalledExactlyOnceWith('Set-Cookie');

    expect(revokeSession).toHaveBeenCalledTimes(1);
  });

  it('restores an unrelated existing cookie on failure', async () => {
    const existing = 'preference=one; Path=/';

    getHeader.mockReturnValueOnce(existing);

    clear.mockImplementationOnce(() => {
      throw new Error('private-cookie-error');
    });

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({ status: 503 });

    expect(setHeader)
      .toHaveBeenCalledExactlyOnceWith(
        'Set-Cookie',
        existing,
      );

    expect(removeHeader).not.toHaveBeenCalled();
    expect(revokeSession).toHaveBeenCalledTimes(1);
  });

  it('restores a snapshot of existing cookie arrays', async () => {
    const existing = [
      'preference=one; Path=/',
      'display=two; Path=/',
    ];

    getHeader.mockReturnValueOnce(existing);

    clear.mockImplementationOnce(() => {
      existing.push('unexpected=partial');
      throw new Error('private-cookie-error');
    });

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({ status: 503 });

    expect(setHeader)
      .toHaveBeenCalledExactlyOnceWith(
        'Set-Cookie',
        [
          'preference=one; Path=/',
          'display=two; Path=/',
        ],
      );
  });

  it('sanitizes cookie restoration failures', async () => {
    clear.mockImplementationOnce(() => {
      throw new Error('private-cookie-error');
    });

    removeHeader.mockImplementationOnce(() => {
      throw new Error('private-restoration-error');
    });

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expect(revokeSession).toHaveBeenCalledTimes(1);
  });

  it('never attempts to reverse completed revocation', async () => {
    clear.mockImplementationOnce(() => {
      throw new Error('private-cookie-error');
    });

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({ status: 503 });

    expect(revokeSession.mock.calls).toEqual([
      [USER_ID, SESSION_ID],
    ]);
  });

  it('classifies the cookie against the signed identity', async () => {
    const input = request();

    await controller.logout(input, response);

    expect(read).toHaveBeenCalledExactlyOnceWith(input);

    expect(belongsToSession)
      .toHaveBeenCalledExactlyOnceWith(
        TOKEN,
        USER_ID,
        SESSION_ID,
      );

    expect(clear)
      .toHaveBeenCalledExactlyOnceWith(response);
  });

  it('preserves an unrelated or unknown refresh cookie', async () => {
    belongsToSession.mockResolvedValueOnce(false);

    await expect(
      controller.logout(request(), response),
    ).resolves.toBeUndefined();

    expect(revokeSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );

    expect(clear).not.toHaveBeenCalled();
    expect(setHeader).not.toHaveBeenCalled();
    expect(removeHeader).not.toHaveBeenCalled();
  });

  it('revokes the target session without a refresh cookie', async () => {
    read.mockReturnValueOnce(null);
    belongsToSession.mockResolvedValueOnce(false);

    await controller.logout(request(), response);

    expect(belongsToSession)
      .toHaveBeenCalledExactlyOnceWith(
        null,
        USER_ID,
        SESSION_ID,
      );

    expect(revokeSession).toHaveBeenCalledTimes(1);
    expect(clear).not.toHaveBeenCalled();
  });

  it('preserves malformed refresh cookies', async () => {
    read.mockImplementationOnce(() => {
      throw new UnauthorizedException(
        'Private cookie validation detail',
      );
    });

    belongsToSession.mockResolvedValueOnce(false);

    await expect(
      controller.logout(request(), response),
    ).resolves.toBeUndefined();

    expect(belongsToSession)
      .toHaveBeenCalledExactlyOnceWith(
        null,
        USER_ID,
        SESSION_ID,
      );

    expect(revokeSession).toHaveBeenCalledTimes(1);
    expect(clear).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected cookie reading failures', async () => {
    read.mockImplementationOnce(() => {
      throw new Error('Private cookie reader failure');
    });

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expect(belongsToSession).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('does not revoke when ownership classification fails', async () => {
    belongsToSession.mockRejectedValueOnce(
      new Error('Private ownership database failure'),
    );

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expectNoMutation();
  });

  it('does not inspect cookies for an invalid access identity', async () => {
    verifyAccessIdentity.mockRejectedValueOnce(
      new UnauthorizedException(),
    );

    await expect(
      controller.logout(request(), response),
    ).rejects.toMatchObject({ status: 401 });

    expect(verifyRestrictedLogoutIdentity)
      .toHaveBeenCalledTimes(1);

    expect(read).not.toHaveBeenCalled();
    expect(belongsToSession).not.toHaveBeenCalled();
    expectNoMutation();
  });

  it('verifies ownership before revocation and clearing', async () => {
    await controller.logout(request(), response);

    const order = [
      verifyAccessIdentity.mock.invocationCallOrder[0]!,
      read.mock.invocationCallOrder[0]!,
      belongsToSession.mock.invocationCallOrder[0]!,
      revokeSession.mock.invocationCallOrder[0]!,
      clear.mock.invocationCallOrder[0]!,
    ];

    expect(order).toEqual(
      [...order].sort((a, b) => a - b),
    );

    expect(new Set(order).size).toBe(5);
  });

  it('clears an owned cookie after idempotent revocation', async () => {
    revokeSession.mockResolvedValueOnce({
      kind: 'ALREADY_REVOKED',
    });

    await expect(
      controller.logout(request(), response),
    ).resolves.toBeUndefined();

    expect(clear).toHaveBeenCalledTimes(1);
  });

});
