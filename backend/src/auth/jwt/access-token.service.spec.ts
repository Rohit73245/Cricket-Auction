import 'reflect-metadata';

import {
  UnauthorizedException,
} from '@nestjs/common';

import { JwtService } from '@nestjs/jwt';

import {
  randomBytes,
  randomUUID,
} from 'node:crypto';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  parseAuthConfig,
} from '../../config/auth.config.js';

import {
  createJwtOptions,
} from './jwt.config.js';

import {
  AccessTokenService,
  type AccessTokenIdentity,
} from './access-token.service.js';

const NOW = 1796526000;

const secret = randomBytes(64).toString('hex');

const config = parseAuthConfig({
  NODE_ENV: 'test',
  AUTH_JWT_SECRET: secret,
});

const identity = {
  userId: randomUUID(),
  sessionId: randomUUID(),
};

const jwt = new JwtService(
  createJwtOptions(config),
);

const rawJwt = new JwtService({
  secret: Buffer.from(secret, 'hex'),
});

const service = new AccessTokenService(
  jwt,
  config,
);

function validClaims(): Record<string, unknown> {
  return {
    sub: identity.userId,
    sid: identity.sessionId,
    jti: randomUUID(),
    type: 'access',
    iss: config.jwt.issuer,
    aud: config.jwt.audience,
    iat: NOW,
    exp: NOW + 900,
  };
}

async function signedClaims(
  overrides: Record<string, unknown> = {},
): Promise<string> {
  return rawJwt.signAsync({
    ...validClaims(),
    ...overrides,
  }, {
    algorithm: 'HS256',
  });
}

async function expectRejected(token: string) {
  const result = await service.verify(token).then(
    () => null,
    (error: unknown) => error,
  );

  expect(result).toBeInstanceOf(
    UnauthorizedException,
  );

  if (!(result instanceof UnauthorizedException)) {
    throw new Error('Expected unauthorized rejection');
  }

  expect(result.getStatus()).toBe(401);

  expect(result.message).toBe(
    'Invalid or expired access token.',
  );
}

describe('Access token service', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date'],
    });

    vi.setSystemTime(new Date(NOW * 1000));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Token issuance and verification', () => {
    it('issues a bearer access token', async () => {
      const result = await service.issue(identity);

      expect(result.tokenType).toBe('Bearer');
      expect(result.expiresIn).toBe(900);

      expect(result.accessToken.split('.'))
        .toHaveLength(3);
    });

    it('verifies a valid issued token', async () => {
      const result = await service.issue(identity);

      const verified = await service.verify(
        result.accessToken,
      );

      expect(verified.userId).toBe(identity.userId);
      expect(verified.sessionId).toBe(identity.sessionId);
    });

    it('includes the correct issuance and expiry times', async () => {
      const result = await service.issue(identity);

      const verified = await service.verify(
        result.accessToken,
      );

      expect(verified.issuedAt).toBe(NOW);
      expect(verified.expiresAt).toBe(NOW + 900);
    });

    it('generates a unique token ID for each issuance', async () => {
      const first = await service.issue(identity);
      const second = await service.issue(identity);

      const a = await service.verify(first.accessToken);
      const b = await service.verify(second.accessToken);

      expect(a.tokenId).not.toBe(b.tokenId);

      expect(first.accessToken)
        .not.toBe(second.accessToken);
    });

    it('returns immutable issuance results', async () => {
      expect(
        Object.isFrozen(await service.issue(identity)),
      ).toBe(true);
    });

    it('returns immutable verification results', async () => {
      const result = await service.issue(identity);

      expect(Object.isFrozen(
        await service.verify(result.accessToken),
      )).toBe(true);
    });

    it('includes only the approved JWT claims', async () => {
      const result = await service.issue(identity);

      const claims = jwt.decode(result.accessToken);

      expect(Object.keys(claims).sort()).toEqual(
        [
          'sub', 'sid', 'jti', 'type',
          'iss', 'aud', 'iat', 'exp',
        ].sort(),
      );
    });

    it('does not include additional identity properties', async () => {
      const input = {
        ...identity,
        email: 'synthetic@example.com',
        role: 'HOST',
        password: 'synthetic-password',
      };

      const result = await service.issue(input);

      const claims = jwt.decode(result.accessToken);

      expect(claims).not.toHaveProperty('email');
      expect(claims).not.toHaveProperty('role');
      expect(claims).not.toHaveProperty('password');
    });

    it('respects a shorter configured token lifetime', async () => {
      const shorterConfig = parseAuthConfig({
        NODE_ENV: 'test',
        AUTH_JWT_SECRET: secret,
        AUTH_ACCESS_TOKEN_TTL_SECONDS: '300',
      });

      const shorterService = new AccessTokenService(
        new JwtService(createJwtOptions(shorterConfig)),
        shorterConfig,
      );

      const result = await shorterService.issue(identity);

      const verified = await shorterService.verify(
        result.accessToken,
      );

      expect(result.expiresIn).toBe(300);

      expect(
        verified.expiresAt - verified.issuedAt,
      ).toBe(300);
    });
  });

  describe('Invalid issuance identities', () => {
    it.each([
      '',
      'invalid-uuid',
      '00000000-0000-0000-0000-000000000000',
      '12345678-1234-1234-8234-123456789012',
      '12345678-1234-4234-1234-123456789012',
      ' ' + identity.userId,
    ])('rejects invalid user UUID: %s', async userId => {
      await expect(service.issue({
        ...identity,
        userId,
      })).rejects.toThrow(
        'Invalid access token identity.',
      );
    });

    it.each([
      '',
      'invalid-session',
      '00000000-0000-0000-0000-000000000000',
      identity.sessionId + ' ',
    ])('rejects invalid session UUID: %s', async sessionId => {
      await expect(service.issue({
        ...identity,
        sessionId,
      })).rejects.toThrow(
        'Invalid access token identity.',
      );
    });

    it('rejects a missing identity', async () => {
      await expect(service.issue(
        undefined as unknown as AccessTokenIdentity,
      )).rejects.toThrow(
        'Invalid access token identity.',
      );
    });

    it('rejects an incomplete identity', async () => {
      await expect(service.issue({
        userId: identity.userId,
      } as AccessTokenIdentity)).rejects.toThrow(
        'Invalid access token identity.',
      );
    });
  });

  describe('Invalid token format', () => {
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
    ])('rejects malformed token: %j', async token => {
      await expectRejected(token);
    });

    it('rejects oversized tokens', async () => {
      await expectRejected(
        'a'.repeat(4097) + '.b.c',
      );
    });

    it('rejects null tokens', async () => {
      await expectRejected(
        null as unknown as string,
      );
    });

    it('rejects non-string tokens', async () => {
      await expectRejected(
        123 as unknown as string,
      );
    });
  });

  describe('Signature and algorithm security', () => {
    it('rejects a tampered signature', async () => {
      const result = await service.issue(identity);

      const parts = result.accessToken.split('.');

      parts[2] =
        (parts[2][0] === 'A' ? 'B' : 'A')
        + parts[2].slice(1);

      await expectRejected(parts.join('.'));
    });

    it('rejects a tampered payload', async () => {
      const result = await service.issue(identity);

      const parts = result.accessToken.split('.');

      const payload = JSON.parse(
        Buffer.from(parts[1], 'base64url')
          .toString('utf8'),
      );

      payload.sub = randomUUID();

      parts[1] = Buffer.from(
        JSON.stringify(payload),
      ).toString('base64url');

      await expectRejected(parts.join('.'));
    });

    it('rejects a token signed with another secret', async () => {
      const otherJwt = new JwtService({
        secret: randomBytes(64),
      });

      await expectRejected(
        await otherJwt.signAsync(validClaims(), {
          algorithm: 'HS256',
        }),
      );
    });

    it.each([
      'HS384',
      'HS512',
    ] as const)('rejects %s tokens', async algorithm => {
      await expectRejected(
        await rawJwt.signAsync(validClaims(), {
          algorithm,
        }),
      );
    });

    it('rejects unsigned tokens', async () => {
      const header = Buffer.from(JSON.stringify({
        alg: 'none',
        typ: 'JWT',
      })).toString('base64url');

      const payload = Buffer.from(
        JSON.stringify(validClaims()),
      ).toString('base64url');

      await expectRejected(`${header}.${payload}.`);
    });
  });

  describe('Claim validation', () => {
    it.each([
      'sub',
      'sid',
      'jti',
      'type',
      'iss',
      'aud',
      'iat',
      'exp',
    ])('rejects missing %s claim', async key => {
      const claims = validClaims();

      delete claims[key];

      const token = await rawJwt.signAsync(claims, {
        algorithm: 'HS256',
        noTimestamp: key === 'iat',
      });

      await expectRejected(token);
    });

    it.each([
      ['sub', 'invalid-user'],
      ['sid', 'invalid-session'],
      ['jti', 'invalid-token-id'],
      ['type', 'refresh'],
      ['type', 'email-verification'],
      ['type', 'password-reset'],
      ['iss', 'another-issuer'],
      ['aud', 'another-audience'],
      ['aud', [config.jwt.audience]],
    ])('rejects invalid %s claim', async (key, value) => {
      await expectRejected(
        await signedClaims({
          [key as string]: value,
        }),
      );
    });

    it.each([
      'role',
      'email',
      'password',
      'permissions',
      'auctionId',
    ])('rejects unexpected %s claim', async key => {
      await expectRejected(
        await signedClaims({
          [key]: 'unexpected-value',
        }),
      );
    });
  });

  describe('Time and expiration validation', () => {
    it('accepts a token one second before expiration', async () => {
      const result = await service.issue(identity);

      vi.setSystemTime(
        new Date((NOW + 899) * 1000),
      );

      await expect(
        service.verify(result.accessToken),
      ).resolves.toHaveProperty(
        'userId',
        identity.userId,
      );
    });

    it('rejects a token exactly at expiration', async () => {
      const result = await service.issue(identity);

      vi.setSystemTime(
        new Date((NOW + 900) * 1000),
      );

      await expectRejected(result.accessToken);
    });

    it('rejects a token after expiration', async () => {
      const result = await service.issue(identity);

      vi.setSystemTime(
        new Date((NOW + 901) * 1000),
      );

      await expectRejected(result.accessToken);
    });

    it('rejects a future issuance timestamp', async () => {
      await expectRejected(await signedClaims({
        iat: NOW + 1,
        exp: NOW + 900,
      }));
    });

    it('rejects an excessive token lifetime', async () => {
      await expectRejected(await signedClaims({
        exp: NOW + 901,
      }));
    });

    it('rejects a token older than the maximum age', async () => {
      await expectRejected(await signedClaims({
        iat: NOW - 901,
        exp: NOW + 10,
      }));
    });

    it('rejects expiration before issuance', async () => {
      await expectRejected(await signedClaims({
        iat: NOW + 100,
        exp: NOW + 50,
      }));
    });

    it('rejects equal issuance and expiration times', async () => {
      await expectRejected(await signedClaims({
        iat: NOW + 10,
        exp: NOW + 10,
      }));
    });

    it('rejects fractional issuance timestamps', async () => {
      await expectRejected(await signedClaims({
        iat: NOW - 0.5,
      }));
    });

    it('rejects fractional expiration timestamps', async () => {
      await expectRejected(await signedClaims({
        exp: NOW + 899.5,
      }));
    });

    it('rejects a future not-before timestamp', async () => {
      await expectRejected(await signedClaims({
        nbf: NOW + 30,
      }));
    });

    it('rejects a negative issuance timestamp', async () => {
      await expectRejected(await signedClaims({
        iat: -1,
      }));
    });
  });
});
