import { describe, expect, it } from 'vitest';
import { requiresStrictAuthJson } from './auth-json-routes.middleware.js';

const routes = [
  'login',
  'enrollment',
  'enrollment/continue',
] as const;

const prefix = '/api/v1/auth/coordinated/google/';

describe('Coordinated Google authentication JSON routes', () => {
  it.each(routes)('protects POST %s', route => {
    const path = prefix + route;

    for (const variant of [
      path,
      path.toUpperCase(),
      path + '/',
      path + '//',
    ]) {
      expect(
        requiresStrictAuthJson('POST', variant),
      ).toBe(true);
    }
  });

  it.each(routes)('excludes other methods for %s', route => {
    for (const method of [
      'GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE',
    ]) {
      expect(
        requiresStrictAuthJson(method, prefix + route),
      ).toBe(false);
    }
  });

  it.each(routes)('excludes unrelated paths for %s', route => {
    for (const path of [
      prefix + route + '-extra',
      prefix + route + '/extra',
      prefix + '/' + route,
      '/api/v2/auth/coordinated/google/' + route,
    ]) {
      expect(
        requiresStrictAuthJson('POST', path),
      ).toBe(false);
    }
  });
});
