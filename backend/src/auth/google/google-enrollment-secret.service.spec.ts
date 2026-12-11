import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  createHash,
  randomBytes,
} from 'node:crypto';

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  GOOGLE_ENROLLMENT_SECRET_POLICY,
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

import {
  GoogleChallengeSecretService,
} from './google-challenge-secret.service.js';

import {
  isValidGoogleNonce,
} from './google-credential.policy.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('node:crypto')>();

  return {
    ...actual,
    randomBytes: vi.fn(actual.randomBytes),
    createHash: vi.fn(actual.createHash),
  };
});

const TOKEN = Buffer.alloc(32, 17).toString('base64url');
const BINDING = Buffer.alloc(32, 29).toString('base64url');

const UNAVAILABLE =
  'Google authentication is temporarily unavailable.';

const INVALID =
  'Invalid or expired Google enrollment.';

describe('GoogleEnrollmentSecretService', () => {
  const service = new GoogleEnrollmentSecretService();

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('defines the fixed enrollment security policy', () => {
    expect(GOOGLE_ENROLLMENT_SECRET_POLICY).toEqual({
      randomBytes: 32,
      secretLength: 43,
      hashLength: 64,
      ttlSeconds: 300,
    });

    expect(
      Object.isFrozen(GOOGLE_ENROLLMENT_SECRET_POLICY),
    ).toBe(true);
  });

  it('generates two independent canonical secrets', () => {
    const result = service.generate();

    expect(isValidGoogleNonce(result.token)).toBe(true);
    expect(isValidGoogleNonce(result.browserBinding)).toBe(true);
    expect(result.token).not.toBe(result.browserBinding);

    expect(result.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.browserBindingHash)
      .toMatch(/^[0-9a-f]{64}$/);
  });

  it('returns only the intended frozen fields', () => {
    const result = service.generate();

    expect(Object.isFrozen(result)).toBe(true);

    expect(Object.keys(result).sort()).toEqual([
      'browserBinding',
      'browserBindingHash',
      'token',
      'tokenHash',
    ]);
  });

  it('generates hashes matching the returned secrets', () => {
    const result = service.generate();

    expect(result.tokenHash)
      .toBe(service.hashToken(result.token));

    expect(result.browserBindingHash)
      .toBe(service.hashBrowserBinding(result.browserBinding));
  });

  it('generates independent secrets across calls', () => {
    const secrets = new Set<string>();

    for (let index = 0; index < 64; index++) {
      const result = service.generate();

      secrets.add(result.token);
      secrets.add(result.browserBinding);
    }

    expect(secrets.size).toBe(128);
  });

  it('requests exactly 32 bytes for each secret', () => {
    service.generate();

    expect(randomBytes).toHaveBeenCalledTimes(2);
    expect(randomBytes).toHaveBeenNthCalledWith(1, 32);
    expect(randomBytes).toHaveBeenNthCalledWith(2, 32);
  });

  it('uses the expected enrollment token hash domain', () => {
    const expected = createHash('sha256')
      .update(
        'cricket-auction:google-enrollment:v1:token:',
        'utf8',
      )
      .update(TOKEN, 'ascii')
      .digest('hex');

    expect(service.hashToken(TOKEN)).toBe(expected);
  });

  it('uses the expected browser binding hash domain', () => {
    const expected = createHash('sha256')
      .update(
        'cricket-auction:google-enrollment:v1:browser-binding:',
        'utf8',
      )
      .update(BINDING, 'ascii')
      .digest('hex');

    expect(service.hashBrowserBinding(BINDING)).toBe(expected);
  });

  it('separates token and browser binding hashes', () => {
    expect(service.hashToken(TOKEN))
      .not.toBe(service.hashBrowserBinding(TOKEN));
  });

  it('separates enrollment from challenge nonce hashes', () => {
    const challenge = new GoogleChallengeSecretService();

    expect(service.hashToken(TOKEN))
      .not.toBe(challenge.hashNonce(TOKEN));
  });

  it('separates enrollment from challenge binding hashes', () => {
    const challenge = new GoogleChallengeSecretService();

    expect(service.hashBrowserBinding(TOKEN))
      .not.toBe(challenge.hashBrowserBinding(TOKEN));
  });

  it('hashes the same token deterministically', () => {
    expect(service.hashToken(TOKEN))
      .toBe(service.hashToken(TOKEN));
  });

  it('hashes different tokens differently', () => {
    expect(service.hashToken(TOKEN))
      .not.toBe(service.hashToken(BINDING));
  });

  it('hashes different bindings differently', () => {
    expect(service.hashBrowserBinding(TOKEN))
      .not.toBe(service.hashBrowserBinding(BINDING));
  });

  const invalidValues: unknown[] = [
    undefined,
    null,
    true,
    false,
    123,
    0,
    {},
    [],
    Buffer.alloc(32),
    '',
    ' ',
    'a'.repeat(42),
    'a'.repeat(44),
    'a'.repeat(43),
    'A'.repeat(42) + '=',
    'A'.repeat(42) + '+',
    'A'.repeat(42) + '/',
    'A'.repeat(42) + ' ',
    TOKEN + '=',
    TOKEN + '\\n',
    ' ' + TOKEN,
    TOKEN.slice(0, -1) + '!',
    TOKEN.slice(0, -1) + 'é',
    'a'.repeat(8192),
  ];

  it.each(invalidValues.map((value) => [value]))(
    'rejects invalid enrollment token %#',
    (value) => {
      expect(() => service.hashToken(value))
        .toThrow(UnauthorizedException);

      expect(() => service.hashToken(value))
        .toThrow(INVALID);

      expect(createHash).not.toHaveBeenCalled();
    },
  );

  it.each(invalidValues.map((value) => [value]))(
    'rejects invalid browser binding %#',
    (value) => {
      expect(() => service.hashBrowserBinding(value))
        .toThrow(UnauthorizedException);

      expect(() => service.hashBrowserBinding(value))
        .toThrow(INVALID);

      expect(createHash).not.toHaveBeenCalled();
    },
  );

  it('rejects duplicate generated secrets', () => {
    vi.mocked(randomBytes)
      .mockImplementationOnce(
        () => Buffer.alloc(32, 7) as never,
      )
      .mockImplementationOnce(
        () => Buffer.alloc(32, 7) as never,
      );

    expect(() => service.generate()).toThrow(UNAVAILABLE);
  });

  it('rejects incorrect random byte lengths', () => {
    vi.mocked(randomBytes).mockImplementationOnce(
      () => Buffer.alloc(31) as never,
    );

    expect(() => service.generate())
      .toThrow(ServiceUnavailableException);
  });

  it('sanitizes random generator failures', () => {
    vi.mocked(randomBytes).mockImplementationOnce(() => {
      throw new Error('private random generator details');
    });

    expect(() => service.generate()).toThrow(UNAVAILABLE);
  });

  it('sanitizes token hashing failures', () => {
    vi.mocked(createHash).mockImplementationOnce(() => {
      throw new Error('private token hashing details');
    });

    expect(() => service.hashToken(TOKEN))
      .toThrow(UNAVAILABLE);
  });

  it('sanitizes binding hashing failures', () => {
    vi.mocked(createHash).mockImplementationOnce(() => {
      throw new Error('private binding hashing details');
    });

    expect(() => service.hashBrowserBinding(BINDING))
      .toThrow(UNAVAILABLE);
  });

  it('sanitizes generation failures during hashing', () => {
    vi.mocked(createHash).mockImplementationOnce(() => {
      throw new Error('private hash details');
    });

    expect(() => service.generate()).toThrow(UNAVAILABLE);
  });

  it('clears temporary random byte buffers', () => {
    const first = Buffer.alloc(32, 11);
    const second = Buffer.alloc(32, 22);

    vi.mocked(randomBytes)
      .mockImplementationOnce(() => first as never)
      .mockImplementationOnce(() => second as never);

    const result = service.generate();

    expect(result.token)
      .toBe(Buffer.alloc(32, 11).toString('base64url'));

    expect(result.browserBinding)
      .toBe(Buffer.alloc(32, 22).toString('base64url'));

    expect(first.equals(Buffer.alloc(32))).toBe(true);
    expect(second.equals(Buffer.alloc(32))).toBe(true);
  });

  it('clears an invalid-length random buffer', () => {
    const bytes = Buffer.alloc(31, 9);

    vi.mocked(randomBytes)
      .mockImplementationOnce(() => bytes as never);

    expect(() => service.generate()).toThrow(UNAVAILABLE);

    expect(bytes.equals(Buffer.alloc(31))).toBe(true);
  });
});
