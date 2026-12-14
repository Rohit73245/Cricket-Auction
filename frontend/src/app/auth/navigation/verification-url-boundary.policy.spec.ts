import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  isVerificationRelatedUrl,
} from './verification-url-boundary.policy';

describe('Verification URL boundary', () => {
  it.each([
    '/auth/verify-email',
    '/auth/verify-email#token=example',
    '/auth/verify-email?token=%ZZ',
    '/auth/verify-email;token=example',
    '/auth/verify-email(aux:other)',
    '/auth/verify-email/extra',
    '/%61uth/verify-email',
    '/auth/%76erify-email',
    '/auth/verify%2Demail',
    '/%61uth/%76erify%2Demail#token=example',
    '/auth/%76erify-email?token=%ZZ',
    '/auth/%76erify-email;token=example',
    '/auth/%76erify-email(aux:other)',
    '/auth/%76erify-email/extra',
  ])('recognizes verification boundary: %s', url => {
    expect(
      isVerificationRelatedUrl(url),
    ).toBe(true);
  });

  it.each([
    '/',
    '/login',
    '/register',
    '/auth/resend-verification',
    '/auth/verify-email-other',
    '/auth/%76erify-email-other',
    '/player-stats#details',
    '/login?next=/auth/verify-email',
    '/auth/%ZZ',
    null,
    undefined,
    42,
    {},
  ])('preserves unrelated inputs: %s', url => {
    expect(
      isVerificationRelatedUrl(url),
    ).toBe(false);
  });
});


describe('Password recovery URL boundary', () => {
  it('recognizes the reset route as protected', () => {
    expect(
      isVerificationRelatedUrl('/auth/reset-password'),
    ).toBe(true);
  });
});
