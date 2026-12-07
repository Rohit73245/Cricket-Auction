import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

const cryptoMocks = vi.hoisted(() => ({
  randomBytes: vi.fn(),
  createHash: vi.fn(),
  update: vi.fn(),
  digest: vi.fn(),
}));

vi.mock('node:crypto', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('node:crypto')>();

  return {
    ...actual,
    randomBytes: cryptoMocks.randomBytes,
    createHash: cryptoMocks.createHash,
  };
});

import {
  RefreshTokenService,
} from './refresh-token.service.js';

const VALID_TOKEN = 'A'.repeat(43);

const VALID_HASH = 'a'.repeat(64);

const INTERNAL_ERROR =
  'synthetic-private-cryptographic-error';

function expectUnavailable(
  operation: () => unknown,
): void {
  let caught: unknown;

  try {
    operation();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(
    ServiceUnavailableException,
  );

  const exception =
    caught as ServiceUnavailableException;

  expect(exception.getStatus()).toBe(503);

  expect(exception.message).toBe(
    'Refresh token operation unavailable.',
  );

  expect(
    JSON.stringify(exception.getResponse()),
  ).not.toContain(INTERNAL_ERROR);
}

function expectUnauthorized(
  operation: () => unknown,
): void {
  let caught: unknown;

  try {
    operation();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(
    UnauthorizedException,
  );

  const exception =
    caught as UnauthorizedException;

  expect(exception.getStatus()).toBe(401);

  expect(exception.message).toBe(
    'Invalid refresh token.',
  );
}

describe('RefreshTokenService cryptographic failures', () => {
  let service: RefreshTokenService;

  let randomBuffer: Buffer;

  beforeEach(() => {
    vi.resetAllMocks();

    service = new RefreshTokenService();

    randomBuffer = Buffer.alloc(32, 7);

    cryptoMocks.randomBytes.mockReturnValue(
      randomBuffer,
    );

    cryptoMocks.createHash.mockReturnValue({
      update: cryptoMocks.update,
    });

    cryptoMocks.update.mockReturnValue({
      digest: cryptoMocks.digest,
    });

    cryptoMocks.digest.mockReturnValue(
      VALID_HASH,
    );
  });

  describe('cryptographic operation contracts', () => {
    it('requests exactly 32 random bytes', () => {
      service.generate();

      expect(
        cryptoMocks.randomBytes,
      ).toHaveBeenCalledExactlyOnceWith(32);
    });

    it('uses SHA-256 for generated tokens', () => {
      service.generate();

      expect(
        cryptoMocks.createHash,
      ).toHaveBeenCalledExactlyOnceWith(
        'sha256',
      );
    });

    it('hashes the exact generated token as UTF-8', () => {
      const expectedToken =
        randomBuffer.toString('base64url');

      const result = service.generate();

      expect(result.token).toBe(expectedToken);

      expect(
        cryptoMocks.update,
      ).toHaveBeenCalledExactlyOnceWith(
        expectedToken,
        'utf8',
      );
    });

    it('requests hexadecimal digest encoding', () => {
      service.generate();

      expect(
        cryptoMocks.digest,
      ).toHaveBeenCalledExactlyOnceWith(
        'hex',
      );
    });

    it('does not generate random bytes when hashing a presented token', () => {
      expect(
        service.hashPresentedToken(VALID_TOKEN),
      ).toBe(VALID_HASH);

      expect(
        cryptoMocks.randomBytes,
      ).not.toHaveBeenCalled();

      expect(
        cryptoMocks.update,
      ).toHaveBeenCalledExactlyOnceWith(
        VALID_TOKEN,
        'utf8',
      );
    });
  });

  describe('random generation failures', () => {
    it('returns a sanitized 503 when random generation throws', () => {
      cryptoMocks.randomBytes.mockImplementation(
        () => {
          throw new Error(INTERNAL_ERROR);
        },
      );

      expectUnavailable(
        () => service.generate(),
      );

      expect(
        cryptoMocks.createHash,
      ).not.toHaveBeenCalled();
    });

    it.each([
      0, 1, 16, 31, 33, 64,
    ])(
      'rejects a random buffer of length %i',
      (length) => {
        const invalidBuffer =
          Buffer.alloc(length, 9);

        cryptoMocks.randomBytes.mockReturnValue(
          invalidBuffer,
        );

        expectUnavailable(
          () => service.generate(),
        );

        expect(
          cryptoMocks.createHash,
        ).not.toHaveBeenCalled();

        expect(
          invalidBuffer.equals(
            Buffer.alloc(length),
          ),
        ).toBe(true);
      },
    );
  });

  describe('hash operation failures', () => {
    it.each([
      'createHash',
      'update',
      'digest',
    ] as const)(
      'sanitizes %s failure during generation',
      (operation) => {
        cryptoMocks[operation]
          .mockImplementation(() => {
            throw new Error(INTERNAL_ERROR);
          });

        expectUnavailable(
          () => service.generate(),
        );

        expect(
          randomBuffer.equals(
            Buffer.alloc(32),
          ),
        ).toBe(true);
      },
    );

    it.each([
      'createHash',
      'update',
      'digest',
    ] as const)(
      'sanitizes %s failure during presented-token hashing',
      (operation) => {
        cryptoMocks[operation]
          .mockImplementation(() => {
            throw new Error(INTERNAL_ERROR);
          });

        expectUnavailable(
          () => service.hashPresentedToken(
            VALID_TOKEN,
          ),
        );

        expect(
          cryptoMocks.randomBytes,
        ).not.toHaveBeenCalled();
      },
    );
  });

  describe('invalid cryptographic output', () => {
    const invalidDigests: unknown[] = [
      '',
      'a'.repeat(63),
      'a'.repeat(65),
      'A'.repeat(64),
      'g'.repeat(64),
      'a'.repeat(63) + '\n',
      null,
      undefined,
      123,
      Buffer.alloc(32),
    ];

    it.each(
      invalidDigests.map((value, index) => ({
        value,
        index,
      })),
    )(
      'rejects invalid generated digest $index',
      ({ value }) => {
        cryptoMocks.digest.mockReturnValue(
          value,
        );

        expectUnavailable(
          () => service.generate(),
        );

        expect(
          randomBuffer.equals(
            Buffer.alloc(32),
          ),
        ).toBe(true);
      },
    );

    it.each(
      invalidDigests.map((value, index) => ({
        value,
        index,
      })),
    )(
      'rejects invalid presented-token digest $index',
      ({ value }) => {
        cryptoMocks.digest.mockReturnValue(
          value,
        );

        expectUnavailable(
          () => service.hashPresentedToken(
            VALID_TOKEN,
          ),
        );
      },
    );
  });

  describe('malformed token rejection', () => {
    const invalidTokens: unknown[] = [
      undefined,
      null,
      false,
      123,
      {},
      [],
      '',
      'A'.repeat(42),
      'A'.repeat(44),
      VALID_TOKEN + '=',
      VALID_TOKEN + '\n',
      'A'.repeat(42) + 'B',
      'A'.repeat(42) + '+',
      VALID_HASH,
    ];

    it.each(
      invalidTokens.map((value, index) => ({
        value,
        index,
      })),
    )(
      'rejects invalid token $index before cryptographic operations',
      ({ value }) => {
        expectUnauthorized(
          () => service.hashPresentedToken(value),
        );

        expect(
          cryptoMocks.randomBytes,
        ).not.toHaveBeenCalled();

        expect(
          cryptoMocks.createHash,
        ).not.toHaveBeenCalled();

        expect(
          cryptoMocks.update,
        ).not.toHaveBeenCalled();

        expect(
          cryptoMocks.digest,
        ).not.toHaveBeenCalled();
      },
    );
  });

  describe('temporary buffer cleanup', () => {
    it('clears the random buffer after successful generation', () => {
      const expectedToken =
        randomBuffer.toString('base64url');

      const result = service.generate();

      expect(
        randomBuffer.equals(
          Buffer.alloc(32),
        ),
      ).toBe(true);

      expect(result.token).toBe(expectedToken);

      expect(result.tokenHash).toBe(
        VALID_HASH,
      );
    });

    it('clears the random buffer after a failed hash', () => {
      cryptoMocks.digest.mockImplementation(
        () => {
          throw new Error(INTERNAL_ERROR);
        },
      );

      expectUnavailable(
        () => service.generate(),
      );

      expect(
        randomBuffer.equals(
          Buffer.alloc(32),
        ),
      ).toBe(true);
    });
  });

  describe('operation recovery', () => {
    it('recovers after a temporary random generation failure', () => {
      cryptoMocks.randomBytes
        .mockImplementationOnce(() => {
          throw new Error(INTERNAL_ERROR);
        });

      expectUnavailable(
        () => service.generate(),
      );

      const result = service.generate();

      expect(result.tokenHash).toBe(
        VALID_HASH,
      );
    });

    it('recovers after a temporary digest failure', () => {
      cryptoMocks.digest
        .mockImplementationOnce(() => {
          throw new Error(INTERNAL_ERROR);
        });

      expectUnavailable(
        () => service.hashPresentedToken(
          VALID_TOKEN,
        ),
      );

      expect(
        service.hashPresentedToken(VALID_TOKEN),
      ).toBe(VALID_HASH);
    });

    it('accepts a valid token after rejecting an invalid token', () => {
      expectUnauthorized(
        () => service.hashPresentedToken(''),
      );

      expect(
        service.hashPresentedToken(VALID_TOKEN),
      ).toBe(VALID_HASH);

      expect(
        cryptoMocks.createHash,
      ).toHaveBeenCalledTimes(1);
    });
  });
});
