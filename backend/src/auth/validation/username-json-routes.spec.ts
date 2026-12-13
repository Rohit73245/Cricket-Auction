import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  requiresStrictAuthJson,
} from './auth-json-routes.middleware.js';

const ROUTE = '/api/v1/auth/username-availability';

describe('Username availability strict JSON route policy', () => {
  it.each([
    ROUTE,
    ROUTE.toUpperCase(),
    '/api/v1/Auth/Username-Availability',
    `${ROUTE}/`,
    `${ROUTE}///`,
    `${ROUTE.toUpperCase()}/`,
  ])('protects POST route %s', path => {
    expect(
      requiresStrictAuthJson('POST', path),
    ).toBe(true);
  });

  it.each([
    'GET',
    'HEAD',
    'OPTIONS',
    'PUT',
    'PATCH',
    'DELETE',
  ])('does not change %s routing', method => {
    expect(
      requiresStrictAuthJson(method, ROUTE),
    ).toBe(false);
  });

  it.each([
    '/api/v1/auth/login',
    '/api/v1/auth/register',
    '/api/v1/auth/verify-email',
    '/api/v1/auth/resend-verification',
    '/api/v1/auth/forgot-password',
    '/api/v1/auth/reset-password',
    '/api/v1/auth/google/challenge',
    '/api/v1/auth/google/login',
    '/api/v1/auth/google/enrollment',
  ])('preserves existing protection for %s', path => {
    expect(
      requiresStrictAuthJson('POST', path),
    ).toBe(true);
  });

  it.each([
    `${ROUTE}-extra`,
    `${ROUTE}/extra`,
    '/api/v1/auth/username',
    '/api/v1/auth/refresh',
    '/api/v1/auth/logout',
    '/api/v1/auctions',
    '/api/v1/players',
    '/api/v2/auth/username-availability',
    '/auth/username-availability',
  ])('does not broaden protection to %s', path => {
    expect(
      requiresStrictAuthJson('POST', path),
    ).toBe(false);
  });
});
