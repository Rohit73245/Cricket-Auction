import { describe, expect, it } from 'vitest';

import {
  AuthResponseValidationError,
  parseCoordinatedGoogleChallengeResponse,
  parseCoordinatedGoogleChallengeAcknowledgementResponse,
  parseCoordinatedGoogleAuthenticationResponse,
} from './auth-response.validation';

describe('coordinated Google response validation', () => {
  const id = '12345678-1234-4234-8234-123456789abc';
  const secret = 'A'.repeat(43);

  const challenge = {
    operationId: id,
    challengeSlot: 'a'.repeat(64),
    nonce: secret,
    expiresAt: '2026-12-15T00:05:00.000Z',
  };

  const enrollment = {
    operationId: id,
    operationSlot: 'b'.repeat(64),
    operationExpiresAt: '2026-12-16T00:00:00.000Z',
    enrollmentSlot: 'c'.repeat(64),
    enrollmentExpiresAt: challenge.expiresAt,
    token: secret,
    fullName: 'Fixture User',
  };

  const registration = {
    status: 'REGISTRATION_REQUIRED',
    enrollment,
  };

  const authenticated = {
    status: 'AUTHENTICATED',
    session: {
      userId: id,
      sessionId: '87654321-4321-4321-8321-abcdef123456',
      accessToken: 'header.payload.signature',
      tokenType: 'Bearer',
      expiresIn: 900,
      sessionCreatedAt: '2026-12-15T00:00:00.000Z',
      sessionExpiresAt: '2027-01-14T00:00:00.000Z',
      refreshCookieSlot: 'd'.repeat(64),
      refreshGeneration: '0',
      contextRevision: '2',
    },
  };

  const contracts = [
    [
      'challenge',
      parseCoordinatedGoogleChallengeResponse,
      challenge,
    ],
    [
      'acknowledgement',
      parseCoordinatedGoogleChallengeAcknowledgementResponse,
      { acknowledged: true },
    ],
    [
      'registration',
      parseCoordinatedGoogleAuthenticationResponse,
      registration,
    ],
    [
      'authentication',
      parseCoordinatedGoogleAuthenticationResponse,
      authenticated,
    ],
  ] as const;

  describe.each(contracts)('%s', (_name, parse, valid) => {
    it('accepts the exact response', () => {
      expect(parse(valid)).toEqual(valid);
      expect(Object.isFrozen(parse(valid))).toBe(true);
    });

    it('rejects unexpected private fields', () => {
      expect(() => parse({
        ...valid,
        browserBinding: 'private-fixture',
      })).toThrow(AuthResponseValidationError);
    });

    it('rejects missing fields', () => {
      const copy: Record<string, unknown> = { ...valid };
      delete copy[Object.keys(copy)[0]];

      expect(() => parse(copy))
        .toThrow(AuthResponseValidationError);
    });

    it.each([null, undefined, [], false, 42, 'invalid'])(
      'rejects malformed body %#',
      value => {
        expect(() => parse(value))
          .toThrow(AuthResponseValidationError);
      },
    );
  });

  it.each([
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + 'B',
    'A'.repeat(42) + '=',
    null,
  ])('rejects malformed nonce %#', nonce => {
    expect(() => parseCoordinatedGoogleChallengeResponse({
      ...challenge,
      nonce,
    })).toThrow(AuthResponseValidationError);
  });

  it.each([
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + 'B',
    null,
  ])('rejects malformed enrollment token %#', token => {
    expect(() => parseCoordinatedGoogleAuthenticationResponse({
      ...registration,
      enrollment: { ...enrollment, token },
    })).toThrow(AuthResponseValidationError);
  });

  it.each(['Fixture User', 'रोहित भोसले', null])(
    'accepts valid name %#',
    fullName => {
      expect(parseCoordinatedGoogleAuthenticationResponse({
        ...registration,
        enrollment: { ...enrollment, fullName },
      })).toEqual({
        ...registration,
        enrollment: { ...enrollment, fullName },
      });
    },
  );

  it.each(['', ' Fixture ', 'A'.repeat(101), 123, 'A\nB'])(
    'rejects invalid name %#',
    fullName => {
      expect(() => parseCoordinatedGoogleAuthenticationResponse({
        ...registration,
        enrollment: { ...enrollment, fullName },
      })).toThrow(AuthResponseValidationError);
    },
  );

  it('rejects overlapping operation and enrollment slots', () => {
    expect(() => parseCoordinatedGoogleAuthenticationResponse({
      ...registration,
      enrollment: {
        ...enrollment,
        enrollmentSlot: enrollment.operationSlot,
      },
    })).toThrow(AuthResponseValidationError);
  });

  it('rejects enrollment expiry beyond operation expiry', () => {
    expect(() => parseCoordinatedGoogleAuthenticationResponse({
      ...registration,
      enrollment: {
        ...enrollment,
        enrollmentExpiresAt: '2026-12-17T00:00:00.000Z',
      },
    })).toThrow(AuthResponseValidationError);
  });

  it('rejects nested private enrollment credentials', () => {
    expect(() => parseCoordinatedGoogleAuthenticationResponse({
      ...registration,
      enrollment: {
        ...enrollment,
        recoveryCredential: 'private-fixture',
      },
    })).toThrow(AuthResponseValidationError);
  });

  it('rejects nested refresh credentials', () => {
    expect(() => parseCoordinatedGoogleAuthenticationResponse({
      ...authenticated,
      session: {
        ...authenticated.session,
        refreshToken: 'private-fixture',
      },
    })).toThrow(AuthResponseValidationError);
  });

  it('rejects status accessors without invoking them', () => {
    const value = Object.defineProperty({}, 'status', {
      enumerable: true,
      get() {
        throw new Error('Accessor must not execute');
      },
    });

    expect(() => parseCoordinatedGoogleAuthenticationResponse(value))
      .toThrow(AuthResponseValidationError);
  });

  it('rejects false challenge acknowledgement', () => {
    expect(() =>
      parseCoordinatedGoogleChallengeAcknowledgementResponse({
        acknowledged: false,
      }),
    ).toThrow(AuthResponseValidationError);
  });

  it('rejects unsupported authentication status', () => {
    expect(() => parseCoordinatedGoogleAuthenticationResponse({
      status: 'UNKNOWN',
    })).toThrow(AuthResponseValidationError);
  });
});
