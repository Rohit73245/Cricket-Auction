import 'reflect-metadata';

import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomBytes, randomUUID } from 'node:crypto';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { parseAuthConfig } from '../../config/auth.config.js';
import { createJwtOptions } from './jwt.config.js';
import { AccessTokenService } from './access-token.service.js';

const NOW = 1796526000;
const MAX_AGE = 30 * 24 * 60 * 60;

const secret = randomBytes(64).toString('hex');

const config = parseAuthConfig({
  NODE_ENV: 'test',
  AUTH_JWT_SECRET: secret,
});

const identity = {
  userId: randomUUID(),
  sessionId: randomUUID(),
};

const rawJwt = new JwtService({
  secret: Buffer.from(secret, 'hex'),
});

const service = new AccessTokenService(
  new JwtService(createJwtOptions(config)),
  config,
);

function expiredClaims(): Record<string, unknown> {
  return {
    sub: identity.userId,
    sid: identity.sessionId,
    jti: randomUUID(),
    type: 'access',
    iss: config.jwt.issuer,
    aud: config.jwt.audience,
    iat: NOW - 901,
    exp: NOW - 1,
  };
}

async function signed(
  overrides: Record<string, unknown> = {},
): Promise<string> {
  return rawJwt.signAsync(
    {
      ...expiredClaims(),
      ...overrides,
    },
    { algorithm: 'HS256' },
  );
}

async function expectRejected(token: unknown) {
  const result = await service
    .verifyForRefresh(token as string)
    .then(
      () => null,
      (error: unknown) => error,
    );

  expect(result).toBeInstanceOf(UnauthorizedException);

  if (!(result instanceof UnauthorizedException)) {
    throw new Error('Expected unauthorized rejection');
  }

  expect(result.getStatus()).toBe(401);
  expect(result.message).toBe(
    'Invalid or expired access token.',
  );
}

describe('Restricted refresh access token verification', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW * 1000));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('Valid signed identity', () => {
    it('accepts a currently valid issued access token', async () => {
      const issued = await service.issue(identity);

      const normal = await service.verify(
        issued.accessToken,
      );

      const refresh = await service.verifyForRefresh(
        issued.accessToken,
      );

      expect(refresh).toEqual(normal);
    });

    it('accepts a correctly signed expired token for refresh', async () => {
      const token = await signed();

      const result = await service.verifyForRefresh(token);

      expect(result.userId).toBe(identity.userId);
      expect(result.sessionId).toBe(identity.sessionId);
      expect(result.issuedAt).toBe(NOW - 901);
      expect(result.expiresAt).toBe(NOW - 1);
    });

    it('returns an immutable identity-only result', async () => {
      const result = await service.verifyForRefresh(
        await signed(),
      );

      expect(Object.isFrozen(result)).toBe(true);

      expect(Object.keys(result).sort()).toEqual([
        'userId',
        'sessionId',
        'tokenId',
        'issuedAt',
        'expiresAt',
      ].sort());
    });

    it('preserves the exact signed token identity', async () => {
      const tokenId = randomUUID();

      const result = await service.verifyForRefresh(
        await signed({ jti: tokenId }),
      );

      expect(result.tokenId).toBe(tokenId);
    });

    it('does not issue new credentials during verification', async () => {
      const token = await signed();

      const issue = vi.spyOn(service, 'issue');

      await service.verifyForRefresh(token);

      expect(issue).not.toHaveBeenCalled();
    });
  });

  describe('Expiration and age boundaries', () => {
    it.each([899, 900, 901, 3600, 86400, MAX_AGE - 1])(
      'accepts an issued token at age %i seconds',
      async age => {
        const issued = await service.issue(identity);

        vi.setSystemTime(
          new Date((NOW + age) * 1000),
        );

        await expect(
          service.verifyForRefresh(issued.accessToken),
        ).resolves.toHaveProperty(
          'sessionId',
          identity.sessionId,
        );
      },
    );

    it.each([MAX_AGE, MAX_AGE + 1, MAX_AGE * 2])(
      'rejects a token at age %i seconds',
      async age => {
        const issued = await service.issue(identity);

        vi.setSystemTime(
          new Date((NOW + age) * 1000),
        );

        await expectRejected(issued.accessToken);
      },
    );

    it.each([900, 901, 86400, MAX_AGE - 1])(
      'normal verification rejects token at age %i',
      async age => {
        const issued = await service.issue(identity);

        vi.setSystemTime(
          new Date((NOW + age) * 1000),
        );

        await service.verifyForRefresh(issued.accessToken);

        await expect(
          service.verify(issued.accessToken),
        ).rejects.toBeInstanceOf(UnauthorizedException);
      },
    );

    it('does not weaken normal verification after refresh verification', async () => {
      const token = await signed();

      await expect(
        service.verify(token),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      await service.verifyForRefresh(token);

      await expect(
        service.verify(token),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('respects a shorter configured access token lifetime', async () => {
      const shorterConfig = parseAuthConfig({
        NODE_ENV: 'test',
        AUTH_JWT_SECRET: secret,
        AUTH_ACCESS_TOKEN_TTL_SECONDS: '300',
      });

      const shorterService = new AccessTokenService(
        new JwtService(createJwtOptions(shorterConfig)),
        shorterConfig,
      );

      const issued = await shorterService.issue(identity);

      vi.setSystemTime(new Date((NOW + 300) * 1000));

      await expect(
        shorterService.verifyForRefresh(issued.accessToken),
      ).resolves.toHaveProperty('expiresAt', NOW + 300);

      await expect(
        shorterService.verify(issued.accessToken),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects excessive lifetime under shorter configuration', async () => {
      const shorterConfig = parseAuthConfig({
        NODE_ENV: 'test',
        AUTH_JWT_SECRET: secret,
        AUTH_ACCESS_TOKEN_TTL_SECONDS: '300',
      });

      const shorterService = new AccessTokenService(
        new JwtService(createJwtOptions(shorterConfig)),
        shorterConfig,
      );

      await expect(
        shorterService.verifyForRefresh(await signed()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('Signature and algorithm security', () => {
    it('rejects a tampered expired-token signature', async () => {
      const parts = (await signed()).split('.');

      parts[2] =
        (parts[2][0] === 'A' ? 'B' : 'A')
        + parts[2].slice(1);

      await expectRejected(parts.join('.'));
    });

    it.each(['sub', 'sid', 'jti', 'exp'])(
      'rejects unsigned modification of %s',
      async key => {
        const parts = (await signed()).split('.');

        const payload = JSON.parse(
          Buffer.from(parts[1], 'base64url').toString('utf8'),
        );

        payload[key] = key === 'exp'
          ? NOW + 100
          : randomUUID();

        parts[1] = Buffer.from(
          JSON.stringify(payload),
        ).toString('base64url');

        await expectRejected(parts.join('.'));
      },
    );

    it('rejects another signing secret', async () => {
      const otherJwt = new JwtService({
        secret: randomBytes(64),
      });

      await expectRejected(
        await otherJwt.signAsync(expiredClaims(), {
          algorithm: 'HS256',
        }),
      );
    });

    it.each(['HS384', 'HS512'] as const)(
      'rejects %s signatures',
      async algorithm => {
        await expectRejected(
          await rawJwt.signAsync(expiredClaims(), {
            algorithm,
          }),
        );
      },
    );

    it('rejects unsigned tokens', async () => {
      const header = Buffer.from(
        JSON.stringify({ alg: 'none', typ: 'JWT' }),
      ).toString('base64url');

      const payload = Buffer.from(
        JSON.stringify(expiredClaims()),
      ).toString('base64url');

      await expectRejected(`${header}.${payload}.`);
    });
  });

  describe('Strict claim validation', () => {
    it.each([
      'sub', 'sid', 'jti', 'type',
      'iss', 'aud', 'iat', 'exp',
    ])('rejects missing %s', async key => {
      const claims = expiredClaims();

      delete claims[key];

      await expectRejected(
        await rawJwt.signAsync(claims, {
          algorithm: 'HS256',
          noTimestamp: key === 'iat',
        }),
      );
    });

    const invalidClaims: Array<[string, unknown]> = [
      ['sub', 'invalid-user'],
      ['sid', 'invalid-session'],
      ['jti', 'invalid-token-id'],
      ['sub', '00000000-0000-0000-0000-000000000000'],
      ['sid', identity.sessionId + ' '],
      ['jti', 123],
      ['type', 'refresh'],
      ['type', 'email-verification'],
      ['type', 'password-reset'],
      ['iss', 'different-issuer'],
      ['aud', 'different-audience'],
      ['aud', [config.jwt.audience]],
    ];

    it.each(invalidClaims)(
      'rejects invalid %s claim',
      async (key, value) => {
        await expectRejected(
          await signed({ [key]: value }),
        );
      },
    );

    it.each([
      'role',
      'email',
      'password',
      'permissions',
      'auctionId',
      'nbf',
    ])('rejects unexpected %s claim', async key => {
      await expectRejected(
        await signed({
          [key]: key === 'nbf'
            ? NOW - 1000
            : 'unexpected-value',
        }),
      );
    });
  });

  describe('Invalid timestamp combinations', () => {
    const invalidTimes: Array<
      [string, Record<string, unknown>]
    > = [
      [
        'future issuance',
        { iat: NOW + 1, exp: NOW + 900 },
      ],
      [
        'excessive lifetime',
        { iat: NOW - 902, exp: NOW - 1 },
      ],
      [
        'equal issuance and expiration',
        { iat: NOW - 100, exp: NOW - 100 },
      ],
      [
        'expiration before issuance',
        { iat: NOW - 100, exp: NOW - 101 },
      ],
      [
        'fractional issuance',
        { iat: NOW - 901.5 },
      ],
      [
        'fractional expiration',
        { exp: NOW - 1.5 },
      ],
      [
        'negative issuance',
        { iat: -1 },
      ],
      [
        'negative expiration',
        { exp: -1 },
      ],
      [
        'future not-before',
        { nbf: NOW + 1 },
      ],
      [
        'unsafe integer issuance',
        { iat: Number.MAX_SAFE_INTEGER + 1 },
      ],
      [
        'unsafe integer expiration',
        { exp: Number.MAX_SAFE_INTEGER + 1 },
      ],
    ];

    it.each(invalidTimes)(
      'rejects %s',
      async (_label, overrides) => {
        await expectRejected(await signed(overrides));
      },
    );
  });

  describe('Malformed token boundaries', () => {
    it.each([
      '',
      'invalid-token',
      'a.b',
      'a.b.c.d',
      'a..c',
      '.b.c',
      'a.b.',
      'a.b.c=',
      'a.b.c ',
      'Bearer a.b.c',
      'a.b.c\n',
      'a'.repeat(4097) + '.b.c',
      null,
      undefined,
      123,
      {},
      true,
    ])('rejects malformed input %#', async token => {
      await expectRejected(token);
    });
  });
});
