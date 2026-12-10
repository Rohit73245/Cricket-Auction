import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { Request } from 'express';

import {
  AuthAccountController,
} from './auth-account.controller.js';

import type {
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import type {
  AccountLookupService,
} from '../account/account-lookup.service.js';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const OTHER_USER_ID =
  '22222222-2222-4222-8222-222222222222';

const SESSION_ID =
  '33333333-3333-4333-8333-333333333333';

const ACCOUNT = Object.freeze({
  id: USER_ID,
  fullName: 'Synthetic Account',
  username: 'synthetic',
  email: 'synthetic@example.com',
  emailVerified: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

function request(
  overrides: Partial<Request> = {},
): Request {
  return {
    headers: {},
    rawHeaders: [],
    query: {},
    body: undefined,
    ...overrides,
  } as Request;
}

describe('AuthAccountController', () => {
  const requireActiveSession = vi.fn();
  const findOwnAccountById = vi.fn();

  let controller: AuthAccountController;

  beforeEach(() => {
    vi.resetAllMocks();

    requireActiveSession.mockResolvedValue({
      identity: {
        userId: USER_ID,
        sessionId: SESSION_ID,
      },
      session: {
        userId: USER_ID,
        sessionId: SESSION_ID,
      },
    });

    findOwnAccountById.mockResolvedValue(ACCOUNT);

    controller = new AuthAccountController(
      {
        requireActiveSession,
      } as unknown as AuthenticatedSessionService,
      {
        findOwnAccountById,
      } as unknown as AccountLookupService,
    );
  });

  it('returns exactly the seven safe account fields', async () => {
    const result = await controller.me(request());

    expect(result).toStrictEqual(ACCOUNT);
    expect(Object.keys(result)).toHaveLength(7);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('uses the authenticated session user ID', async () => {
    const input = request();

    await controller.me(input);

    expect(requireActiveSession)
      .toHaveBeenCalledExactlyOnceWith(input);

    expect(findOwnAccountById)
      .toHaveBeenCalledExactlyOnceWith(USER_ID);

    expect(
      requireActiveSession.mock.invocationCallOrder[0],
    ).toBeLessThan(
      findOwnAccountById.mock.invocationCallOrder[0]!,
    );
  });

  it('does not query the account before authentication completes', async () => {
    let release!: (value: unknown) => void;

    requireActiveSession.mockReturnValue(
      new Promise(resolve => {
        release = resolve;
      }),
    );

    const pending = controller.me(request());

    expect(findOwnAccountById).not.toHaveBeenCalled();

    release({
      identity: {
        userId: USER_ID,
        sessionId: SESSION_ID,
      },
      session: {
        userId: USER_ID,
        sessionId: SESSION_ID,
      },
    });

    await expect(pending).resolves.toEqual(ACCOUNT);
  });

  it('permits an unverified account to read its own profile', async () => {
    const result = await controller.me(request());

    expect(result.emailVerified).toBe(false);
  });

  it('returns the current email verification state', async () => {
    findOwnAccountById.mockResolvedValue({
      ...ACCOUNT,
      emailVerified: true,
    });

    const result = await controller.me(request());

    expect(result.emailVerified).toBe(true);
  });

  it('excludes wider internal credential records', async () => {
    findOwnAccountById.mockResolvedValue({
      ...ACCOUNT,
      passwordHash: 'synthetic-secret',
      refreshToken: 'synthetic-refresh',
      sessionId: SESSION_ID,
      usernameNormalized: 'synthetic',
      identities: [],
      sessions: [],
      authTokens: [],
      roles: ['HOST'],
    });

    expect(await controller.me(request()))
      .toStrictEqual(ACCOUNT);
  });

  it.each([
    'missing token',
    'invalid token',
    'expired token',
    'revoked session',
    'expired session',
  ])('rejects %s before account lookup', async () => {
    requireActiveSession.mockRejectedValue(
      new UnauthorizedException(
        'Invalid authentication credentials.',
      ),
    );

    await expect(controller.me(request()))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(findOwnAccountById).not.toHaveBeenCalled();
  });

  it('preserves sanitized authentication availability errors', async () => {
    requireActiveSession.mockRejectedValue(
      new ServiceUnavailableException(
        'Authentication temporarily unavailable. Please try again.',
      ),
    );

    await expect(controller.me(request()))
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(findOwnAccountById).not.toHaveBeenCalled();
  });

  it('rejects a missing account', async () => {
    findOwnAccountById.mockResolvedValue(null);

    await expect(controller.me(request()))
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('never exposes an unrelated account', async () => {
    findOwnAccountById.mockResolvedValue({
      ...ACCOUNT,
      id: OTHER_USER_ID,
    });

    await expect(controller.me(request()))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('sanitizes unexpected account lookup errors', async () => {
    findOwnAccountById.mockRejectedValue(
      new Error('synthetic database secret'),
    );

    await expect(controller.me(request()))
      .rejects.toThrow(
        'Authentication temporarily unavailable. Please try again.',
      );
  });

  it.each([
    null,
    [],
    '',
    'payload',
    0,
    true,
    { userId: OTHER_USER_ID },
    { email: 'other@example.com' },
    { accessToken: 'synthetic' },
    { refreshToken: 'synthetic' },
    new Date(),
  ])('rejects invalid body %#', async body => {
    await expect(controller.me(request({ body })))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(requireActiveSession).not.toHaveBeenCalled();
    expect(findOwnAccountById).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    {},
    Object.create(null),
  ])('accepts an empty parsed body %#', async body => {
    await expect(controller.me(request({ body })))
      .resolves.toEqual(ACCOUNT);
  });

  it.each([
    { userId: OTHER_USER_ID },
    { email: 'other@example.com' },
    { token: 'synthetic' },
    { username: 'other' },
  ])('rejects query parameters %#', async query => {
    await expect(controller.me(request({ query })))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(requireActiveSession).not.toHaveBeenCalled();
  });

  it.each([
    { 'content-length': '1' },
    { 'content-length': '2' },
    { 'content-length': '00' },
    { 'content-length': 'invalid' },
    { 'transfer-encoding': 'chunked' },
    { 'transfer-encoding': '' },
  ])('rejects unexpected body framing %#', async headers => {
    await expect(controller.me(request({ headers })))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(requireActiveSession).not.toHaveBeenCalled();
  });

  it('accepts an explicit zero content length', async () => {
    await expect(controller.me(request({
      headers: { 'content-length': '0' },
    }))).resolves.toEqual(ACCOUNT);
  });
});
