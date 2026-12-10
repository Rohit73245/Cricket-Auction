import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  createHash,
  randomBytes,
} from 'node:crypto';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  OneTimeTokenService,
  ONE_TIME_TOKEN_POLICY,
  isOneTimeTokenPurpose,
  isCanonicalOneTimeToken,
  isCanonicalOneTimeTokenHash,
  type OneTimeTokenPurpose,
} from './one-time-token.service.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('node:crypto')>();

  return {
    ...actual,
    randomBytes: vi.fn(actual.randomBytes),
    createHash: vi.fn(actual.createHash),
  };
});

const EMAIL = 'EMAIL_VERIFICATION' as const;
const RESET = 'PASSWORD_RESET' as const;

const TOKEN = Buffer.alloc(32, 17).toString('base64url');

const service = new OneTimeTokenService();

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(randomBytes).mockReset();
  vi.mocked(createHash).mockReset();
});

describe('OneTimeTokenService', () => {
  it('uses the approved cryptographic policy', () => {
    expect(ONE_TIME_TOKEN_POLICY).toEqual({
      randomBytes: 32,
      tokenLength: 43,
      hashLength: 64,
      tokenEncoding: 'base64url',
      hashAlgorithm: 'sha256',
      hashEncoding: 'hex',
    });

    expect(Object.isFrozen(ONE_TIME_TOKEN_POLICY))
      .toBe(true);
  });

  it.each([EMAIL, RESET])(
    'generates canonical credentials for %s',
    (purpose) => {
      const result = service.generate(purpose);

      expect(isCanonicalOneTimeToken(result.token))
        .toBe(true);

      expect(isCanonicalOneTimeTokenHash(result.tokenHash))
        .toBe(true);

      expect(result.tokenHash).toBe(
        service.hashPresentedToken(purpose, result.token),
      );

      expect(Object.keys(result).sort())
        .toEqual(['token', 'tokenHash']);

      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it('generates distinct tokens and hashes', () => {
    const tokens = new Set<string>();
    const hashes = new Set<string>();

    for (let index = 0; index < 128; index++) {
      const result = service.generate(EMAIL);

      tokens.add(result.token);
      hashes.add(result.tokenHash);
    }

    expect(tokens.size).toBe(128);
    expect(hashes.size).toBe(128);
  });

  it.each([EMAIL, RESET])(
    'uses the exact domain-separated hash for %s',
    async (purpose) => {
      const actual =
        await vi.importActual<typeof import('node:crypto')>(
          'node:crypto',
        );

      const expected = actual.createHash('sha256')
        .update(
          `cricket-auction:one-time:v1:${purpose}:${TOKEN}`,
          'utf8',
        )
        .digest('hex');

      expect(service.hashPresentedToken(purpose, TOKEN))
        .toBe(expected);
    },
  );

  it('produces deterministic hashes', () => {
    expect(service.hashPresentedToken(EMAIL, TOKEN))
      .toBe(service.hashPresentedToken(EMAIL, TOKEN));
  });

  it('separates email verification and password reset', () => {
    expect(service.hashPresentedToken(EMAIL, TOKEN))
      .not.toBe(service.hashPresentedToken(RESET, TOKEN));
  });

  it('separates one-time tokens from refresh token hashes', () => {
    const refreshHash = createHash('sha256')
      .update(TOKEN, 'utf8')
      .digest('hex');

    expect(service.hashPresentedToken(EMAIL, TOKEN))
      .not.toBe(refreshHash);

    expect(service.hashPresentedToken(RESET, TOKEN))
      .not.toBe(refreshHash);
  });

  it.each([EMAIL, RESET])(
    'recognizes supported purpose %s',
    (purpose) => {
      expect(isOneTimeTokenPurpose(purpose)).toBe(true);
    },
  );

  it.each([
    null,
    undefined,
    '',
    'REFRESH_TOKEN',
    'email_verification',
    'EMAIL_VERIFICATION ',
    123,
    {},
    [],
  ])('rejects unsupported purpose %#', (purpose) => {
    expect(isOneTimeTokenPurpose(purpose)).toBe(false);

    expect(() => service.generate(
      purpose as OneTimeTokenPurpose,
    )).toThrow(ServiceUnavailableException);

    expect(() => service.hashPresentedToken(
      purpose as OneTimeTokenPurpose,
      TOKEN,
    )).toThrow(ServiceUnavailableException);
  });

  it.each([
    null,
    undefined,
    '',
    123,
    true,
    {},
    [],
    Buffer.alloc(32),
    'A'.repeat(42),
    'A'.repeat(44),
    TOKEN + '=',
    TOKEN + '\n',
    ' ' + TOKEN.slice(1),
    '+' + TOKEN.slice(1),
    '/' + TOKEN.slice(1),
    'A'.repeat(42) + 'B',
  ])('rejects malformed token %#', (value) => {
    expect(isCanonicalOneTimeToken(value)).toBe(false);

    expect(() => service.hashPresentedToken(EMAIL, value))
      .toThrow(BadRequestException);

    expect(() => service.hashPresentedToken(RESET, value))
      .toThrow('Invalid or expired authentication token.');
  });

  it.each([
    '0'.repeat(64),
    'abcdef0123456789'.repeat(4),
  ])('accepts canonical hash %#', (hash) => {
    expect(isCanonicalOneTimeTokenHash(hash)).toBe(true);
  });

  it.each([
    null,
    undefined,
    123,
    {},
    [],
    '',
    'a'.repeat(63),
    'a'.repeat(65),
    'A'.repeat(64),
    'g'.repeat(64),
    'a'.repeat(63) + '\n',
  ])('rejects malformed hash %#', (hash) => {
    expect(isCanonicalOneTimeTokenHash(hash)).toBe(false);
  });

  it('clears the temporary random byte buffer', () => {
    const bytes = Buffer.alloc(32, 23);

    vi.mocked(randomBytes).mockImplementationOnce(
      () => bytes,
    );

    const result = service.generate(EMAIL);

    expect(isCanonicalOneTimeToken(result.token))
      .toBe(true);

    expect(bytes.equals(Buffer.alloc(32))).toBe(true);
  });

  it('sanitizes random generation failures', () => {
    vi.mocked(randomBytes).mockImplementationOnce(() => {
      throw new Error('PRIVATE_CRYPTO_FAILURE');
    });

    expect(() => service.generate(EMAIL))
      .toThrow(ServiceUnavailableException);
  });

  it('rejects an incorrect random byte count', () => {
    const bytes = Buffer.alloc(31, 23);

    vi.mocked(randomBytes).mockImplementationOnce(
      () => bytes,
    );

    expect(() => service.generate(EMAIL))
      .toThrow(ServiceUnavailableException);

    expect(bytes.equals(Buffer.alloc(31))).toBe(true);
  });

  it('sanitizes hashing failures', () => {
    vi.mocked(createHash).mockImplementationOnce(() => {
      throw new Error('PRIVATE_HASH_FAILURE');
    });

    expect(() => service.hashPresentedToken(EMAIL, TOKEN))
      .toThrow(
        'Authentication temporarily unavailable. Please try again.',
      );
  });

  it('clears random bytes when hashing fails', () => {
    const bytes = Buffer.alloc(32, 23);

    vi.mocked(randomBytes).mockImplementationOnce(
      () => bytes,
    );

    vi.mocked(createHash).mockImplementationOnce(() => {
      throw new Error('PRIVATE_HASH_FAILURE');
    });

    expect(() => service.generate(EMAIL))
      .toThrow(ServiceUnavailableException);

    expect(bytes.equals(Buffer.alloc(32))).toBe(true);
  });
});
