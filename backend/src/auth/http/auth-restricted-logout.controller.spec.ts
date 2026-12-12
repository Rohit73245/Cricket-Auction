import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { createHash } from 'node:crypto';

import type { Request, Response } from 'express';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthLogoutController } from './auth-logout.controller.js';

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

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const IDENTITY = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
});

const TOKEN =
  Buffer.alloc(32, 7).toString('base64url');

const HASH = createHash('sha256')
  .update(TOKEN)
  .digest('hex');

function request(
  overrides: Partial<Request> = {},
): Request {
  return {
    body: undefined,
    query: {},
    headers: {
      authorization: 'Bearer fixture.payload.signature',
    },
    ...overrides,
  } as Request;
}

describe('Restricted logout controller security', () => {
  const verifyAccessIdentity = vi.fn();
  const verifyRestrictedLogoutIdentity = vi.fn();

  const revokeSession = vi.fn();
  const revokeSessionWithCurrentRefreshHash = vi.fn();

  const read = vi.fn();
  const clear = vi.fn();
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
      revokeSessionWithCurrentRefreshHash,
    } as unknown as SessionRevocationService,
    {
      read,
      clear,
    } as unknown as RefreshCookieService,
    {
      belongsToSession,
    } as unknown as SessionCookieOwnershipService,
  );

  beforeEach(() => {
    vi.resetAllMocks();

    verifyAccessIdentity.mockRejectedValue(
      new UnauthorizedException(),
    );

    verifyRestrictedLogoutIdentity.mockResolvedValue(
      IDENTITY,
    );

    revokeSession.mockResolvedValue({
      kind: 'REVOKED',
    });

    revokeSessionWithCurrentRefreshHash.mockResolvedValue({
      kind: 'REVOKED',
    });

    read.mockReturnValue(TOKEN);
    belongsToSession.mockResolvedValue(true);
    getHeader.mockReturnValue(undefined);
  });

  function expectNoCookieMutation(): void {
    expect(clear).not.toHaveBeenCalled();
    expect(setHeader).not.toHaveBeenCalled();
    expect(removeHeader).not.toHaveBeenCalled();
  }

  function expectNoRevocation(): void {
    expect(revokeSession).not.toHaveBeenCalled();

    expect(revokeSessionWithCurrentRefreshHash)
      .not.toHaveBeenCalled();

    expectNoCookieMutation();
  }

  describe('restricted success and isolation', () => {
    it('uses restricted verification after ordinary rejection', async () => {
      const input = request();

      await expect(
        controller.logout(input, response),
      ).resolves.toBeUndefined();

      expect(verifyAccessIdentity)
        .toHaveBeenCalledExactlyOnceWith(input);

      expect(verifyRestrictedLogoutIdentity)
        .toHaveBeenCalledExactlyOnceWith(input);

      expect(revokeSessionWithCurrentRefreshHash)
        .toHaveBeenCalledExactlyOnceWith(
          USER_ID,
          SESSION_ID,
          HASH,
        );

      expect(revokeSession).not.toHaveBeenCalled();

      expect(belongsToSession).not.toHaveBeenCalled();

      expect(clear)
        .toHaveBeenCalledExactlyOnceWith(response);
    });

    it('passes only the canonical hash to restricted revocation', async () => {
      await controller.logout(request(), response);

      expect(
        revokeSessionWithCurrentRefreshHash.mock.calls,
      ).toEqual([
        [USER_ID, SESSION_ID, HASH],
      ]);

      expect(HASH).toMatch(/^[a-f0-9]{64}$/);
      expect(HASH).not.toBe(TOKEN);
    });

    it('waits for revocation before clearing the cookie', async () => {
      let complete!: (
        value: { kind: 'REVOKED' },
      ) => void;

      revokeSessionWithCurrentRefreshHash
        .mockImplementationOnce(
          () => new Promise(resolve => {
            complete = resolve;
          }),
        );

      const operation =
        controller.logout(request(), response);

      await vi.waitFor(() => {
        expect(revokeSessionWithCurrentRefreshHash)
          .toHaveBeenCalledTimes(1);
      });

      expectNoCookieMutation();

      complete({ kind: 'REVOKED' });

      await expect(operation)
        .resolves.toBeUndefined();

      expect(clear).toHaveBeenCalledTimes(1);
    });

    it('does not consult historical cookie ownership', async () => {
      belongsToSession.mockRejectedValue(
        new Error('Unexpected ownership lookup'),
      );

      await expect(
        controller.logout(request(), response),
      ).resolves.toBeUndefined();

      expect(belongsToSession)
        .not.toHaveBeenCalled();
    });

    it('does not fall back to ordinary revocation', async () => {
      revokeSessionWithCurrentRefreshHash
        .mockRejectedValueOnce(
          new UnauthorizedException(),
        );

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 401 });

      expect(revokeSession).not.toHaveBeenCalled();
      expectNoCookieMutation();
    });
  });

  describe('identity verification boundaries', () => {
    it('rejects invalid restricted identity before reading cookies', async () => {
      verifyRestrictedLogoutIdentity
        .mockRejectedValueOnce(
          new UnauthorizedException(),
        );

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 401 });

      expect(read).not.toHaveBeenCalled();
      expect(getHeader).not.toHaveBeenCalled();

      expectNoRevocation();
    });

    it('does not attempt restricted verification on ordinary service failure', async () => {
      verifyAccessIdentity.mockRejectedValueOnce(
        new ServiceUnavailableException(),
      );

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 503 });

      expect(verifyRestrictedLogoutIdentity)
        .not.toHaveBeenCalled();

      expect(read).not.toHaveBeenCalled();

      expectNoRevocation();
    });

    it('preserves restricted verifier service failure', async () => {
      verifyRestrictedLogoutIdentity
        .mockRejectedValueOnce(
          new ServiceUnavailableException(),
        );

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 503 });

      expect(read).not.toHaveBeenCalled();

      expectNoRevocation();
    });
  });

  describe('refresh credential boundaries', () => {
    it.each([
      null,
      undefined,
      '',
      'invalid',
      'a'.repeat(42),
      'a'.repeat(44),
      TOKEN + '=',
      ' ' + TOKEN,
      TOKEN + ' ',
      TOKEN.slice(0, -1) + 'B',
      123,
      {},
      [],
    ])('rejects missing or malformed cookie %#', async value => {
      read.mockReturnValueOnce(value);

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 401 });

      expect(belongsToSession)
        .not.toHaveBeenCalled();

      expect(getHeader).not.toHaveBeenCalled();

      expectNoRevocation();
    });

    it('rejects cookie parsing authentication failure', async () => {
      read.mockImplementationOnce(() => {
        throw new UnauthorizedException();
      });

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 401 });

      expectNoRevocation();
    });

    it('fails closed on unexpected cookie reader failure', async () => {
      read.mockImplementationOnce(() => {
        throw new Error('Internal cookie failure');
      });

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 503 });

      expectNoRevocation();
    });
  });

  describe('transaction rejection and failure', () => {
    it.each([
      'unknown credential',
      'historical credential',
      'different user',
      'different session',
      'revoked session',
      'expired session',
    ])('preserves transaction rejection: %s', async reason => {
      revokeSessionWithCurrentRefreshHash
        .mockRejectedValueOnce(
          new UnauthorizedException(reason),
        );

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 401 });

      expect(revokeSessionWithCurrentRefreshHash)
        .toHaveBeenCalledExactlyOnceWith(
          USER_ID,
          SESSION_ID,
          HASH,
        );

      expect(revokeSession).not.toHaveBeenCalled();
      expect(belongsToSession).not.toHaveBeenCalled();

      expectNoCookieMutation();
    });

    it.each([
      new Error('Transaction failed'),
      new ServiceUnavailableException(),
    ])('maps transaction failure to 503 %#', async error => {
      revokeSessionWithCurrentRefreshHash
        .mockRejectedValueOnce(error);

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 503 });

      expect(revokeSession).not.toHaveBeenCalled();

      expectNoCookieMutation();
    });

    it('does not revoke when response header inspection fails', async () => {
      getHeader.mockImplementationOnce(() => {
        throw new Error('Response header failure');
      });

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 503 });

      expectNoRevocation();
    });
  });

  describe('cookie clearing failure', () => {
    it('removes a failed new cookie header after revocation', async () => {
      clear.mockImplementationOnce(() => {
        throw new Error('Cookie clearing failed');
      });

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 503 });

      expect(revokeSessionWithCurrentRefreshHash)
        .toHaveBeenCalledTimes(1);

      expect(removeHeader)
        .toHaveBeenCalledExactlyOnceWith('Set-Cookie');

      expect(revokeSession).not.toHaveBeenCalled();
    });

    it('restores previous cookie headers on clearing failure', async () => {
      const existing = ['fixture=preserved'];

      getHeader.mockReturnValueOnce(existing);

      clear.mockImplementationOnce(() => {
        throw new Error('Cookie clearing failed');
      });

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 503 });

      expect(setHeader)
        .toHaveBeenCalledExactlyOnceWith(
          'Set-Cookie',
          existing,
        );

      expect(revokeSessionWithCurrentRefreshHash)
        .toHaveBeenCalledTimes(1);
    });

    it('does not retry revocation when header restoration fails', async () => {
      clear.mockImplementationOnce(() => {
        throw new Error('Cookie clearing failed');
      });

      removeHeader.mockImplementationOnce(() => {
        throw new Error('Header restoration failed');
      });

      await expect(
        controller.logout(request(), response),
      ).rejects.toMatchObject({ status: 503 });

      expect(revokeSessionWithCurrentRefreshHash)
        .toHaveBeenCalledTimes(1);

      expect(revokeSession).not.toHaveBeenCalled();
    });
  });

  describe('ordinary logout compatibility', () => {
    it('uses ordinary revocation for a valid access identity', async () => {
      verifyAccessIdentity.mockResolvedValueOnce(
        IDENTITY,
      );

      await expect(
        controller.logout(request(), response),
      ).resolves.toBeUndefined();

      expect(verifyRestrictedLogoutIdentity)
        .not.toHaveBeenCalled();

      expect(revokeSessionWithCurrentRefreshHash)
        .not.toHaveBeenCalled();

      expect(revokeSession)
        .toHaveBeenCalledExactlyOnceWith(
          USER_ID,
          SESSION_ID,
        );

      expect(belongsToSession)
        .toHaveBeenCalledExactlyOnceWith(
          TOKEN,
          USER_ID,
          SESSION_ID,
        );

      expect(clear).toHaveBeenCalledTimes(1);
    });

    it('preserves unrelated cookies during ordinary logout', async () => {
      verifyAccessIdentity.mockResolvedValueOnce(
        IDENTITY,
      );

      belongsToSession.mockResolvedValueOnce(false);

      await expect(
        controller.logout(request(), response),
      ).resolves.toBeUndefined();

      expect(revokeSession)
        .toHaveBeenCalledTimes(1);

      expect(revokeSessionWithCurrentRefreshHash)
        .not.toHaveBeenCalled();

      expectNoCookieMutation();
    });

    it('permits ordinary logout without a refresh cookie', async () => {
      verifyAccessIdentity.mockResolvedValueOnce(
        IDENTITY,
      );

      read.mockReturnValueOnce(null);
      belongsToSession.mockResolvedValueOnce(false);

      await expect(
        controller.logout(request(), response),
      ).resolves.toBeUndefined();

      expect(revokeSession)
        .toHaveBeenCalledTimes(1);

      expect(verifyRestrictedLogoutIdentity)
        .not.toHaveBeenCalled();

      expectNoCookieMutation();
    });
  });

  describe('request validation', () => {
    const invalidRequests: Partial<Request>[] = [
      { body: { token: TOKEN } },
      { body: 'unexpected' },
      { body: [TOKEN] },
      { query: { token: TOKEN } },
      { query: { sessionId: SESSION_ID } },
      { headers: { 'content-length': '1' } },
      { headers: { 'transfer-encoding': 'chunked' } },
    ];

    it.each(invalidRequests)(
      'rejects invalid request before authentication %#',
      async overrides => {
        await expect(
          controller.logout(
            request(overrides),
            response,
          ),
        ).rejects.toBeInstanceOf(
          BadRequestException,
        );

        expect(verifyAccessIdentity)
          .not.toHaveBeenCalled();

        expect(verifyRestrictedLogoutIdentity)
          .not.toHaveBeenCalled();

        expect(read).not.toHaveBeenCalled();

        expectNoRevocation();
      },
    );
  });
});
