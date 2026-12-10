import {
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
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import type {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import type {
  SessionLookupService,
} from '../session/session-lookup.service.js';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const OTHER_ID =
  '33333333-3333-4333-8333-333333333333';

const TOKEN = 'header.payload.signature';

const IDENTITY = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  tokenId: OTHER_ID,
  issuedAt: 1800000000,
  expiresAt: 1800000900,
});

const SESSION = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  createdAt: '2027-01-15T08:00:00.000Z',
  expiresAt: '2027-02-14T08:00:00.000Z',
  lastUsedAt: '2027-01-15T08:00:00.000Z',
});

type AuthRequest = Pick<
  Request,
  'headers' | 'rawHeaders'
>;

function request(
  authorization = `Bearer ${TOKEN}`,
): AuthRequest {
  return {
    headers: { authorization },
    rawHeaders: ['Authorization', authorization],
  };
}

describe('AuthenticatedSessionService', () => {
  const verify = vi.fn();
  const findActiveSession = vi.fn();

  const service = new AuthenticatedSessionService(
    { verify } as unknown as AccessTokenService,
    { findActiveSession } as unknown as SessionLookupService,
  );

  beforeEach(() => {
    vi.resetAllMocks();
    verify.mockResolvedValue(IDENTITY);
    findActiveSession.mockResolvedValue(SESSION);
  });

  it('verifies signed identity without looking up a session', async () => {
    await expect(
      service.verifyAccessIdentity(request()),
    ).resolves.toBe(IDENTITY);

    expect(verify).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(findActiveSession).not.toHaveBeenCalled();
  });

  it('requires an active session for protected resources', async () => {
    const result = await service.requireActiveSession(
      request(),
    );

    expect(result).toEqual({
      identity: IDENTITY,
      session: SESSION,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(findActiveSession)
      .toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        SESSION_ID,
      );

    expect(verify.mock.invocationCallOrder[0])
      .toBeLessThan(
        findActiveSession.mock.invocationCallOrder[0]!,
      );
  });

  it.each([
    'bearer',
    'BEARER',
    'Bearer',
  ])('accepts the case-insensitive %s scheme', async scheme => {
    await expect(
      service.verifyAccessIdentity(
        request(`${scheme} ${TOKEN}`),
      ),
    ).resolves.toBe(IDENTITY);
  });

  it.each([
    '',
    'Bearer',
    'Basic header.payload.signature',
    'Bearer opaque-token',
    'Bearer header.payload',
    'Bearer header.payload.signature.extra',
    'Bearer  header.payload.signature',
    ' Bearer header.payload.signature',
    'Bearer header.payload.signature ',
    'Bearer header.payload.signature\n',
    'Bearer\theader.payload.signature',
    'Bearer header..signature',
    'Bearer header.payload.sign=ature',
    'Bearer header.payload.signature, Bearer a.b.c',
    `Bearer ${'a'.repeat(4096)}.b.c`,
  ])('rejects malformed authorization: %s', async value => {
    await expect(
      service.requireActiveSession(request(value)),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(verify).not.toHaveBeenCalled();
    expect(findActiveSession).not.toHaveBeenCalled();
  });

  it.each([
    { headers: {}, rawHeaders: [] },
    {
      headers: { authorization: ['Bearer a.b.c'] },
      rawHeaders: ['Authorization', 'Bearer a.b.c'],
    },
    {
      headers: { authorization: `Bearer ${TOKEN}` },
      rawHeaders: [],
    },
    {
      headers: { authorization: `Bearer ${TOKEN}` },
      rawHeaders: ['Authorization'],
    },
    {
      headers: { authorization: `Bearer ${TOKEN}` },
      rawHeaders: ['Authorization', 'Bearer a.b.c'],
    },
    {
      headers: { authorization: `Bearer ${TOKEN}` },
      rawHeaders: [
        'Authorization', `Bearer ${TOKEN}`,
        'authorization', `Bearer ${TOKEN}`,
      ],
    },
    {
      headers: { authorization: `Bearer ${TOKEN}` },
      rawHeaders: [
        'Authorization', `Bearer ${TOKEN}`,
        'authorization', 'Bearer a.b.c',
      ],
    },
    {
      headers: { authorization: `Bearer ${TOKEN}` },
      rawHeaders: [
        'Authorization', `Bearer ${TOKEN}`,
        123, 'invalid',
      ],
    },
    {
      headers: { authorization: `Bearer ${TOKEN}` },
      rawHeaders: null,
    },
    null,
  ])('rejects ambiguous or invalid header structures', async input => {
    await expect(
      service.requireActiveSession(
        input as unknown as AuthRequest,
      ),
    ).rejects.toMatchObject({ status: 401 });

    expect(verify).not.toHaveBeenCalled();
    expect(findActiveSession).not.toHaveBeenCalled();
  });

  it('accepts unrelated well-formed headers', async () => {
    const input = request();

    input.rawHeaders.push(
      'Accept', 'application/json',
      'Host', 'localhost',
    );

    await expect(
      service.verifyAccessIdentity(input),
    ).resolves.toBe(IDENTITY);
  });

  it('rejects invalid or expired signed credentials', async () => {
    verify.mockRejectedValue(
      new UnauthorizedException('Sensitive internal detail'),
    );

    await expect(
      service.requireActiveSession(request()),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(findActiveSession).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected token verification failures', async () => {
    verify.mockRejectedValue(
      new Error('Sensitive internal detail'),
    );

    await expect(
      service.requireActiveSession(request()),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expect(findActiveSession).not.toHaveBeenCalled();
  });

  it('rejects a revoked or expired database session', async () => {
    findActiveSession.mockRejectedValue(
      new UnauthorizedException('Session inactive'),
    );

    await expect(
      service.requireActiveSession(request()),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });
  });

  it.each([
    new Error('Sensitive database detail'),
    new ServiceUnavailableException('Sensitive detail'),
  ])('sanitizes session lookup failures', async error => {
    findActiveSession.mockRejectedValue(error);

    await expect(
      service.requireActiveSession(request()),
    ).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });
  });

  it.each([
    null,
    undefined,
    { ...SESSION, userId: OTHER_ID },
    { ...SESSION, sessionId: OTHER_ID },
    {},
  ])('rejects inconsistent session lookup results', async result => {
    findActiveSession.mockResolvedValue(result);

    await expect(
      service.requireActiveSession(request()),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('accepts normalized database identities', async () => {
    const userId =
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    const sessionId =
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    verify.mockResolvedValue({
      ...IDENTITY,
      userId: userId.toUpperCase(),
      sessionId: sessionId.toUpperCase(),
    });

    findActiveSession.mockResolvedValue({
      ...SESSION,
      userId,
      sessionId,
    });

    await expect(
      service.requireActiveSession(request()),
    ).resolves.toMatchObject({
      session: { userId, sessionId },
    });
  });
});
