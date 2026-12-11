import { describe, expect, it } from 'vitest';

import {
  requiresStrictAuthJson,
} from './auth-json-routes.middleware.js';

const GOOGLE_ROUTES = [
  '/api/v1/auth/google/challenge',
  '/api/v1/auth/google/login',
  '/api/v1/auth/google/enrollment',
];

const EXISTING_ROUTES = [
  '/api/v1/auth/login',
  '/api/v1/auth/register',
  '/api/v1/auth/verify-email',
  '/api/v1/auth/resend-verification',
  '/api/v1/auth/forgot-password',
  '/api/v1/auth/reset-password',
];

describe('Google strict JSON route selection', () => {
  it.each(GOOGLE_ROUTES)(
    'protects POST %s',
    route => {
      expect(requiresStrictAuthJson('POST', route)).toBe(true);
    },
  );

  it.each(GOOGLE_ROUTES)(
    'protects case variants of %s',
    route => {
      expect(
        requiresStrictAuthJson('POST', route.toUpperCase()),
      ).toBe(true);
    },
  );

  it.each(GOOGLE_ROUTES)(
    'protects trailing slash variants of %s',
    route => {
      expect(
        requiresStrictAuthJson('POST', route + '/'),
      ).toBe(true);

      expect(
        requiresStrictAuthJson('POST', route + '///'),
      ).toBe(true);
    },
  );

  it.each([
    'GET',
    'HEAD',
    'OPTIONS',
    'PUT',
    'PATCH',
    'DELETE',
  ])('does not select %s requests', method => {
    for (const route of GOOGLE_ROUTES) {
      expect(requiresStrictAuthJson(method, route)).toBe(false);
    }
  });

  it.each([
    '/api/v1/auth/google',
    '/api/v1/auth/google/callback',
    '/api/v1/auth/google/login/extra',
    '/api/v1/auth/google/enrollment/extra',
    '/api/v1/auth/google/challenge-extra',
    '/api/v1/auth/google//login',
    '/api/v1/auth/google/%6cogin',
    '/api/v1/auth/google-login',
    '/api/v1/auth/refresh',
    '/api/v1/auth/logout',
    '/api/v1/auctions',
  ])('does not select unrelated route %s', route => {
    expect(requiresStrictAuthJson('POST', route)).toBe(false);
  });

  it.each(EXISTING_ROUTES)(
    'preserves existing strict route %s',
    route => {
      expect(requiresStrictAuthJson('POST', route)).toBe(true);
    },
  );
});
