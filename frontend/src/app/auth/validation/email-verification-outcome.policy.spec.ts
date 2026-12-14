import { HttpErrorResponse } from '@angular/common/http';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

import {
  classifyEmailVerificationFailure,
} from './email-verification-outcome.policy';

import type {
  EmailVerificationFailure,
} from './email-verification-outcome.policy';

describe('classifyEmailVerificationFailure', () => {
  const cases: ReadonlyArray<
    readonly [number, EmailVerificationFailure]
  > = [
    [400, 'INVALID_LINK'],
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
    [0, 'UNCONFIRMED'],
    [401, 'UNCONFIRMED'],
    [403, 'UNCONFIRMED'],
    [404, 'UNCONFIRMED'],
    [408, 'UNCONFIRMED'],
    [409, 'UNCONFIRMED'],
    [410, 'UNCONFIRMED'],
    [422, 'UNCONFIRMED'],
    [500, 'UNCONFIRMED'],
    [502, 'UNCONFIRMED'],
    [504, 'UNCONFIRMED'],
    [200, 'UNCONFIRMED'],
    [201, 'UNCONFIRMED'],
    [204, 'UNCONFIRMED'],
    [302, 'UNCONFIRMED'],
  ];

  it.each(cases)(
    'maps HTTP %s to %s',
    (status, expected) => {
      const error = new HttpErrorResponse({
        status,
        error: {
          token: 'sensitive-test-token',
          message: 'private backend information',
        },
      });

      expect(
        classifyEmailVerificationFailure(error),
      ).toBe(expected);
    },
  );

  it('rejects malformed successful responses', () => {
    expect(
      classifyEmailVerificationFailure(
        new AuthResponseValidationError(),
      ),
    ).toBe('INVALID_RESPONSE');
  });

  it.each([
    null,
    undefined,
    true,
    false,
    400,
    429,
    503,
    'VERIFIED',
    {},
    { status: 400 },
    { status: 429 },
    { status: 503 },
    { verified: true },
    new Error('private credential'),
  ])('fails closed for an unknown error', error => {
    expect(
      classifyEmailVerificationFailure(error),
    ).toBe('UNCONFIRMED');
  });

  it('does not trust a success claim in an error body', () => {
    const error = new HttpErrorResponse({
      status: 400,
      error: {
        verified: true,
        message: 'Verification successful',
      },
    });

    expect(
      classifyEmailVerificationFailure(error),
    ).toBe('INVALID_LINK');
  });

  it('never exposes sensitive response information', () => {
    const error = new HttpErrorResponse({
      status: 503,
      url: 'https://example.test/private',
      error: {
        token: 'private-token',
        email: 'private@example.test',
      },
    });

    expect(
      classifyEmailVerificationFailure(error),
    ).toBe('UNAVAILABLE');
  });
});
