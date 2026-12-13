import { vi, type Mock } from 'vitest';
import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  AuthSessionRecoveryController,
} from './auth-session-recovery.controller.js';

import type {
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import type {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

describe('AuthSessionRecoveryController', () => {
  const identity = Object.freeze({
    userId: '11111111-1111-4111-8111-111111111111',
    sessionId: '22222222-2222-4222-8222-222222222222',
  });

  let verifyAccessIdentity: Mock;
  let revokeSession: Mock;
  let controller: AuthSessionRecoveryController;

  function request(
    overrides: Record<string, unknown> = {},
  ): Request {
    return {
      body: undefined,
      query: {},
      headers: {
        authorization: 'Bearer synthetic-test-token',
        'content-length': '0',
      },
      ...overrides,
    } as unknown as Request;
  }

  beforeEach(() => {
    verifyAccessIdentity = vi.fn()
      .mockResolvedValue(identity);

    revokeSession = vi.fn()
      .mockResolvedValue({ kind: 'REVOKED' });

    controller = new AuthSessionRecoveryController(
      {
        verifyAccessIdentity,
      } as unknown as AuthenticatedSessionService,
      {
        revokeSession,
      } as unknown as SessionRevocationService,
    );
  });

  it('revokes exactly the signed user and session', async () => {
    const req = request();

    await expect(controller.recover(req))
      .resolves.toBeUndefined();

    expect(verifyAccessIdentity)
      .toHaveBeenCalledTimes(1);

    expect(verifyAccessIdentity)
      .toHaveBeenCalledWith(req);

    expect(revokeSession)
      .toHaveBeenCalledTimes(1);

    expect(revokeSession).toHaveBeenCalledWith(
      identity.userId,
      identity.sessionId,
    );
  });

  it('accepts an already revoked result', async () => {
    revokeSession.mockResolvedValue({
      kind: 'ALREADY_REVOKED',
    });

    await expect(controller.recover(request()))
      .resolves.toBeUndefined();
  });

  it('accepts an empty parser-generated body', async () => {
    await expect(controller.recover(request({
      body: {},
    }))).resolves.toBeUndefined();
  });

  it('accepts a null-prototype empty body', async () => {
    await expect(controller.recover(request({
      body: Object.create(null),
    }))).resolves.toBeUndefined();
  });

  it('accepts an absent content-length header', async () => {
    await expect(controller.recover(request({
      headers: {
        authorization: 'Bearer synthetic-test-token',
      },
    }))).resolves.toBeUndefined();
  });

  it.each([
    ['null', null],
    ['array', []],
    ['string', ''],
    ['number', 0],
    ['boolean', false],
    ['session override', { sessionId: 'other-session' }],
    ['user override', { userId: 'other-user' }],
    ['unexpected field', { unexpected: true }],
    ['date object', new Date(0)],
    ['buffer', Buffer.alloc(0)],
  ])('rejects a %s body', async (_label, body) => {
    await expect(controller.recover(request({
      body,
    }))).rejects.toBeInstanceOf(BadRequestException);

    expect(verifyAccessIdentity).not.toHaveBeenCalled();
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    { sessionId: 'other-session' },
    { userId: 'other-user' },
    { unexpected: '' },
  ])('rejects query parameters', async (query) => {
    await expect(controller.recover(request({
      query,
    }))).rejects.toBeInstanceOf(BadRequestException);

    expect(verifyAccessIdentity).not.toHaveBeenCalled();
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it.each(['1', '2', '00', 'invalid'])(
    'rejects content-length %s',
    async (length) => {
      await expect(controller.recover(request({
        headers: {
          'content-length': length,
        },
      }))).rejects.toBeInstanceOf(BadRequestException);

      expect(verifyAccessIdentity).not.toHaveBeenCalled();
      expect(revokeSession).not.toHaveBeenCalled();
    },
  );

  it('rejects transfer encoding', async () => {
    await expect(controller.recover(request({
      headers: {
        'transfer-encoding': 'chunked',
      },
    }))).rejects.toBeInstanceOf(BadRequestException);

    expect(verifyAccessIdentity).not.toHaveBeenCalled();
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    'Missing credential',
    'Malformed credential',
    'Invalid signature',
    'Expired credential',
    'Invalid issuer',
    'Invalid audience',
  ])('preserves authentication rejection: %s', async (message) => {
    verifyAccessIdentity.mockRejectedValue(
      new UnauthorizedException(message),
    );

    await expect(controller.recover(request()))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('does not revoke when identity verification fails', async () => {
    verifyAccessIdentity.mockRejectedValue(
      new ServiceUnavailableException(),
    );

    await expect(controller.recover(request()))
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('does not derive session identity from cookies', async () => {
    await controller.recover(request({
      cookies: {
        refreshToken: 'unrelated-synthetic-cookie',
      },
    }));

    expect(revokeSession).toHaveBeenCalledTimes(1);

    expect(revokeSession).toHaveBeenCalledWith(
      identity.userId,
      identity.sessionId,
    );
  });

  it('rejects unauthorized revocation', async () => {
    revokeSession.mockRejectedValue(
      new UnauthorizedException('Internal detail'),
    );

    await expect(controller.recover(request()))
      .rejects.toMatchObject({
        message: 'Invalid authentication credentials.',
      });
  });

  it('maps database failure to service unavailable', async () => {
    revokeSession.mockRejectedValue(
      new Error('Synthetic database failure'),
    );

    await expect(controller.recover(request()))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('does not expose internal database details', async () => {
    revokeSession.mockRejectedValue(
      new Error('Synthetic confidential detail'),
    );

    await expect(controller.recover(request()))
      .rejects.toMatchObject({
        message:
          'Authentication temporarily unavailable. Please try again.',
      });
  });

  it.each([
    undefined,
    null,
    {},
    { kind: 'UNKNOWN' },
    { kind: 'FAILED' },
    { kind: 'NOT_FOUND' },
  ])('fails closed for unexpected revocation result', async (result) => {
    revokeSession.mockResolvedValue(result);

    await expect(controller.recover(request()))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('waits for revocation confirmation', async () => {
    let complete!: (value: unknown) => void;

    revokeSession.mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );

    let completed = false;

    const operation = controller.recover(request())
      .then(() => {
        completed = true;
      });

    await Promise.resolve();
    await Promise.resolve();

    expect(revokeSession).toHaveBeenCalledTimes(1);
    expect(completed).toBe(false);

    complete({ kind: 'REVOKED' });

    await operation;

    expect(completed).toBe(true);
  });
});
