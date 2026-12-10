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

import type {
  PrismaService,
} from '../../prisma.service.js';

import type {
  RefreshTokenService,
} from './refresh-token.service.js';

import {
  SessionCookieOwnershipService,
} from './session-cookie-ownership.service.js';

import {
  identifyRefreshToken,
} from './session-transaction.policy.js';

vi.mock('./session-transaction.policy.js', () => ({
  identifyRefreshToken: vi.fn(),
}));

const USER_ID =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const SESSION_ID =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const OTHER_ID =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const TOKEN =
  Buffer.alloc(32, 1).toString('base64url');

const HASH = 'a'.repeat(64);

const IDENTITY = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  source: 'CURRENT' as const,
});

describe('SessionCookieOwnershipService', () => {
  const hashPresentedToken = vi.fn();

  const identify = vi.mocked(identifyRefreshToken);

  const prisma = {} as PrismaService;

  const service = new SessionCookieOwnershipService(
    prisma,
    {
      hashPresentedToken,
    } as unknown as RefreshTokenService,
  );

  beforeEach(() => {
    vi.resetAllMocks();

    hashPresentedToken.mockReturnValue(HASH);

    identify.mockResolvedValue(IDENTITY);
  });

  function check(
    token: unknown = TOKEN,
    userId: unknown = USER_ID,
    sessionId: unknown = SESSION_ID,
  ): Promise<boolean> {
    return service.belongsToSession(
      token,
      userId,
      sessionId,
    );
  }

  it('recognizes matching cookie ownership', async () => {
    await expect(check()).resolves.toBe(true);

    expect(hashPresentedToken)
      .toHaveBeenCalledExactlyOnceWith(TOKEN);

    expect(identify)
      .toHaveBeenCalledExactlyOnceWith(
        prisma,
        HASH,
      );
  });

  it('hashes the token before database identification', async () => {
    await check();

    expect(
      hashPresentedToken.mock.invocationCallOrder[0],
    ).toBeLessThan(
      identify.mock.invocationCallOrder[0]!,
    );

    expect(identify.mock.calls[0]?.[1])
      .not.toBe(TOKEN);
  });

  it('accepts normalized signed identities', async () => {
    await expect(
      check(
        TOKEN,
        USER_ID.toUpperCase(),
        SESSION_ID.toUpperCase(),
      ),
    ).resolves.toBe(true);
  });

  it('accepts historical token ownership returned by the helper', async () => {
    const historicalToken =
      Buffer.alloc(32, 2).toString('base64url');

    identify.mockResolvedValueOnce({
      ...IDENTITY,
      source: 'HISTORICAL',
    });

    await expect(
      check(historicalToken),
    ).resolves.toBe(true);

    expect(hashPresentedToken)
      .toHaveBeenCalledExactlyOnceWith(
        historicalToken,
      );

    expect(identify)
      .toHaveBeenCalledExactlyOnceWith(
        prisma,
        HASH,
      );
  });

  it.each([
    {
      userId: OTHER_ID,
      sessionId: SESSION_ID,
    },
    {
      userId: USER_ID,
      sessionId: OTHER_ID,
    },
    {
      userId: OTHER_ID,
      sessionId: OTHER_ID,
    },
  ])('rejects unrelated cookie ownership %#', async identity => {
    identify.mockResolvedValueOnce({
      ...identity,
      source: 'CURRENT',
    });

    await expect(check()).resolves.toBe(false);
  });

  it('rejects an unknown refresh token', async () => {
    identify.mockResolvedValueOnce(null);

    await expect(check()).resolves.toBe(false);
  });

  it('does not query the database without a cookie', async () => {
    await expect(check(null)).resolves.toBe(false);

    expect(hashPresentedToken).not.toHaveBeenCalled();
    expect(identify).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'invalid',
    'not-a-uuid',
    null,
    123,
    {},
    [],
    'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa',
  ])('rejects invalid signed user identity %#', async userId => {
    await expect(
      check(TOKEN, userId),
    ).rejects.toMatchObject({ status: 503 });

    expect(hashPresentedToken).not.toHaveBeenCalled();
    expect(identify).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'invalid',
    null,
    123,
    {},
    [],
    'bbbbbbbb-bbbb-1bbb-8bbb-bbbbbbbbbbbb',
  ])('rejects invalid signed session identity %#', async sessionId => {
    await expect(
      check(TOKEN, USER_ID, sessionId),
    ).rejects.toMatchObject({ status: 503 });

    expect(hashPresentedToken).not.toHaveBeenCalled();
    expect(identify).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'malformed-token',
    123,
    {},
    [],
  ])('rejects malformed refresh credentials %#', async token => {
    hashPresentedToken.mockImplementationOnce(() => {
      throw new UnauthorizedException(
        'Private token validation detail',
      );
    });

    await expect(check(token)).resolves.toBe(false);

    expect(identify).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected hashing failures', async () => {
    hashPresentedToken.mockImplementationOnce(() => {
      throw new Error('Private hashing failure');
    });

    await expect(check()).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });

    expect(identify).not.toHaveBeenCalled();
  });

  it.each([
    new Error('Private database failure'),
    new UnauthorizedException('Private lookup failure'),
    new ServiceUnavailableException('Private connection failure'),
  ])('sanitizes database identification failures %#', async error => {
    identify.mockRejectedValueOnce(error);

    await expect(check()).rejects.toMatchObject({
      status: 503,
      message:
        'Authentication temporarily unavailable. Please try again.',
    });
  });

  it('does not cache ownership between requests', async () => {
    identify
      .mockResolvedValueOnce(IDENTITY)
      .mockResolvedValueOnce({
        userId: USER_ID,
        sessionId: OTHER_ID,
        source: 'CURRENT',
      });

    await expect(check()).resolves.toBe(true);
    await expect(check()).resolves.toBe(false);

    expect(identify).toHaveBeenCalledTimes(2);
  });
});
