import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { UnauthorizedException } from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedCredentialCookieService,
  type CoordinatedCredentialCookieKind,
} from './coordinated-credential-cookie.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

const kinds = [
  ['context', 2592000000],
  ['operation', 86400000],
  ['refresh', 2592000000],
  ['challenge', 300000],
  ['enrollment', 300000],
] as const;

const NOW = Date.UTC(2026, 11, 14, 10);

describe('CoordinatedCredentialCookieService', () => {
  const credentials = new BrowserContextCredentialService();

  const issued = credentials.generate();
  const unrelated = credentials.generate();

  const slot = issued.cookieSlot;
  const token = issued.credential;

  function service(secure = true) {
    return new CoordinatedCredentialCookieService({
      cookie: { secure },
    } as ConstructorParameters<
      typeof CoordinatedCredentialCookieService
    >[0]);
  }

  function name(kind: string, selectedSlot = slot) {
    return `cricket_auction_${kind}_${selectedSlot}`;
  }

  function request(
    raw: unknown,
    cookies: unknown,
  ): Pick<Request, 'headers' | 'cookies'> {
    return {
      headers: { cookie: raw },
      cookies,
    } as Pick<Request, 'headers' | 'cookies'>;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('monotonic challenge cookie delivery', () => {
    it.each([
      NOW - 86400000,
      NOW,
      NOW + 86400000,
    ])('ignores wall-clock changes: %s', (wallClock) => {
      vi.setSystemTime(wallClock);

      const response = { cookie: vi.fn() };

      service().setChallengeWithRemainingLifetime(
        response,
        slot,
        token,
        59999,
      );

      expect(response.cookie).toHaveBeenCalledExactlyOnceWith(
        name('challenge'),
        token,
        {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/api/v1/auth',
          maxAge: 59000,
        },
      );
    });

    it.each([
      -1, 0, 999, 300001, NaN, Infinity, -Infinity,
    ])('rejects invalid remaining lifetime: %s', (remaining) => {
      const response = { cookie: vi.fn() };

      expect(() => service().setChallengeWithRemainingLifetime(
        response,
        slot,
        token,
        remaining,
      )).toThrow(TypeError);

      expect(response.cookie).not.toHaveBeenCalled();
    });

    it('rejects an invalid credential', () => {
      const response = { cookie: vi.fn() };

      expect(() => service().setChallengeWithRemainingLifetime(
        response,
        slot,
        'invalid',
        60000,
      )).toThrow(TypeError);

      expect(response.cookie).not.toHaveBeenCalled();
    });

    it('rejects an invalid cookie slot', () => {
      const response = { cookie: vi.fn() };

      expect(() => service().setChallengeWithRemainingLifetime(
        response,
        'invalid',
        token,
        60000,
      )).toThrow(UnauthorizedException);

      expect(response.cookie).not.toHaveBeenCalled();
    });

    it('accepts the maximum permitted lifetime', () => {
      const response = { cookie: vi.fn() };

      service().setChallengeWithRemainingLifetime(
        response,
        slot,
        token,
        300000,
      );

      expect(response.cookie).toHaveBeenCalledWith(
        name('challenge'),
        token,
        expect.objectContaining({ maxAge: 300000 }),
      );
    });
  });

  describe.each(kinds)('%s cookies', (kind, maximum) => {
    it('sets a protected and independently named cookie', () => {
      const response = { cookie: vi.fn() };

      service().set(
        response,
        kind,
        slot,
        token,
        new Date(NOW + 60000),
      );

      expect(response.cookie).toHaveBeenCalledExactlyOnceWith(
        name(kind),
        token,
        {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/api/v1/auth',
          maxAge: 60000,
        },
      );
    });

    it('caps the maximum lifetime', () => {
      const response = { cookie: vi.fn() };

      service().set(
        response,
        kind,
        slot,
        token,
        new Date(NOW + maximum + 86400000),
      );

      expect(response.cookie).toHaveBeenCalledWith(
        name(kind),
        token,
        expect.objectContaining({ maxAge: maximum }),
      );
    });

    it('rounds remaining lifetime down', () => {
      const response = { cookie: vi.fn() };

      service().set(
        response,
        kind,
        slot,
        token,
        new Date(NOW + 1999),
      );

      expect(response.cookie).toHaveBeenCalledWith(
        name(kind),
        token,
        expect.objectContaining({ maxAge: 1000 }),
      );
    });

    it('reads the exact credential', () => {
      expect(service().read(
        request(
          `other=value; ${name(kind)}=${token}`,
          { other: 'value', [name(kind)]: token },
        ),
        kind,
        slot,
      )).toBe(token);
    });

    it('returns null for an absent target cookie', () => {
      expect(service().read(
        request(undefined, {}),
        kind,
        slot,
      )).toBeNull();
    });

    it('ignores an unrelated cookie slot', () => {
      const other = name(kind, unrelated.cookieSlot);

      expect(service().read(
        request(
          `${other}=${unrelated.credential}`,
          { [other]: unrelated.credential },
        ),
        kind,
        slot,
      )).toBeNull();
    });

    it('rejects duplicate target cookies', () => {
      expect(() => service().read(
        request(
          `${name(kind)}=${token}; ${name(kind)}=${token}`,
          { [name(kind)]: token },
        ),
        kind,
        slot,
      )).toThrow(UnauthorizedException);
    });

    it('rejects inconsistent parsed credentials', () => {
      expect(() => service().read(
        request(
          `${name(kind)}=${token}`,
          { [name(kind)]: unrelated.credential },
        ),
        kind,
        slot,
      )).toThrow(UnauthorizedException);
    });

    it('rejects a parsed cookie absent from the raw header', () => {
      expect(() => service().read(
        request(undefined, { [name(kind)]: token }),
        kind,
        slot,
      )).toThrow(UnauthorizedException);
    });

    it('rejects a raw cookie absent from parsed cookies', () => {
      expect(() => service().read(
        request(`${name(kind)}=${token}`, {}),
        kind,
        slot,
      )).toThrow(UnauthorizedException);
    });

    it('clears only the exact cookie', () => {
      const response = { clearCookie: vi.fn() };

      service().clear(response, kind, slot);

      expect(response.clearCookie).toHaveBeenCalledExactlyOnceWith(
        name(kind),
        {
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/api/v1/auth',
        },
      );
    });
  });

  it.each([
    '',
    'invalid',
    'a'.repeat(63),
    'A'.repeat(64),
    'a'.repeat(65),
    null,
    undefined,
  ])('rejects invalid cookie slot %s', (invalid) => {
    const response = {
      cookie: vi.fn(),
      clearCookie: vi.fn(),
    };

    expect(() => service().set(
      response,
      'context',
      invalid,
      token,
      new Date(NOW + 60000),
    )).toThrow(UnauthorizedException);

    expect(() => service().read(
      request(undefined, {}),
      'context',
      invalid,
    )).toThrow(UnauthorizedException);

    expect(() => service().clear(
      response,
      'context',
      invalid,
    )).toThrow(UnauthorizedException);

    expect(response.cookie).not.toHaveBeenCalled();
    expect(response.clearCookie).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'invalid',
    `${token}=`,
    `${token} `,
    `"${token}"`,
    '%41'.repeat(43),
  ])('rejects malformed raw credential %s', (invalid) => {
    expect(() => service().read(
      request(
        `${name('refresh')}=${invalid}`,
        { [name('refresh')]: invalid },
      ),
      'refresh',
      slot,
    )).toThrow(UnauthorizedException);
  });

  it.each([
    new Date(NOW - 1),
    new Date(NOW),
    new Date(NOW + 999),
    new Date(NaN),
  ])('rejects invalid or expired lifetime', (expiry) => {
    const response = { cookie: vi.fn() };

    expect(() => service().set(
      response,
      'refresh',
      slot,
      token,
      expiry,
    )).toThrow(TypeError);

    expect(response.cookie).not.toHaveBeenCalled();
  });

  it('rejects an invalid credential before issuing cookies', () => {
    const response = { cookie: vi.fn() };

    expect(() => service().set(
      response,
      'context',
      slot,
      'invalid',
      new Date(NOW + 60000),
    )).toThrow(TypeError);

    expect(response.cookie).not.toHaveBeenCalled();
  });

  it('rejects an unsupported cookie category', () => {
    expect(() => service().read(
      request(undefined, {}),
      'unknown' as CoordinatedCredentialCookieKind,
      slot,
    )).toThrow(UnauthorizedException);
  });

  it('rejects non-string raw cookie headers', () => {
    expect(() => service().read(
      request([`${name('context')}=${token}`], {}),
      'context',
      slot,
    )).toThrow(UnauthorizedException);
  });

  it('rejects a target cookie without an equals separator', () => {
    expect(() => service().read(
      request(name('context'), {}),
      'context',
      slot,
    )).toThrow(UnauthorizedException);
  });

  it('rejects whitespace inside the target cookie name', () => {
    expect(() => service().read(
      request(
        `${name('context')} =${token}`,
        { [name('context')]: token },
      ),
      'context',
      slot,
    )).toThrow(UnauthorizedException);
  });

  it('respects configured Secure protection', () => {
    const response = { cookie: vi.fn() };

    service(false).set(
      response,
      'context',
      slot,
      token,
      new Date(NOW + 60000),
    );

    expect(response.cookie).toHaveBeenCalledWith(
      name('context'),
      token,
      expect.objectContaining({
        secure: false,
        httpOnly: true,
      }),
    );
  });
});
