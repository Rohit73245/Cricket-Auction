import type {
  Request,
  Response,
} from 'express';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  authNoStoreMiddleware,
} from './auth-no-store.middleware.js';

function execute(path: string) {
  const setHeader = vi.fn();
  const next = vi.fn();

  authNoStoreMiddleware(
    { path } as Request,
    { setHeader } as unknown as Response,
    next,
  );

  return { setHeader, next };
}

describe('Authentication no-store middleware', () => {
  it.each([
    '/api/v1/auth',
    '/api/v1/auth/',
    '/api/v1/auth/register',
    '/api/v1/auth/login',
    '/api/v1/auth/refresh',
    '/api/v1/auth/logout',
    '/api/v1/auth/me',
    '/API/V1/AUTH/LOGIN',
    '/api/v1/auth/unknown',
  ])('protects authentication path %s', (path) => {
    const result = execute(path);

    expect(result.setHeader)
      .toHaveBeenCalledExactlyOnceWith(
        'Cache-Control',
        'no-store',
      );

    expect(result.next)
      .toHaveBeenCalledExactlyOnceWith();
  });

  it.each([
    '/',
    '/api/v1',
    '/api/v1/auctions',
    '/api/v1/players',
    '/api/v1/authentication',
    '/api/v1/auth-extra',
    '/api/v2/auth/login',
    '/other/api/v1/auth/login',
  ])('leaves unrelated path unchanged: %s', (path) => {
    const result = execute(path);

    expect(result.setHeader).not.toHaveBeenCalled();

    expect(result.next)
      .toHaveBeenCalledExactlyOnceWith();
  });

  it('sets the cache header before continuing', () => {
    const calls: string[] = [];

    authNoStoreMiddleware(
      { path: '/api/v1/auth/login' } as Request,
      {
        setHeader: () => {
          calls.push('header');
        },
      } as unknown as Response,
      () => {
        calls.push('next');
      },
    );

    expect(calls).toEqual(['header', 'next']);
  });
});
