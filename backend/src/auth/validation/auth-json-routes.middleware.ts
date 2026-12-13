import type {
  RequestHandler,
} from 'express';

import {
  createAuthJsonMiddleware,
} from './auth-json.middleware.js';

export function requiresStrictAuthJson(
  method: string,
  path: string,
): boolean {
  if (method !== 'POST') {
    return false;
  }

  const normalizedPath = path
    .toLowerCase()
    .replace(/\/+$/, '');

  return (
    normalizedPath === '/api/v1/auth/login' ||
    normalizedPath === '/api/v1/auth/register' ||
    normalizedPath === '/api/v1/auth/verify-email' ||
    normalizedPath === '/api/v1/auth/resend-verification' ||
    normalizedPath === '/api/v1/auth/forgot-password' ||
    normalizedPath === '/api/v1/auth/reset-password' ||
    normalizedPath === '/api/v1/auth/google/challenge' ||
    normalizedPath === '/api/v1/auth/google/login' ||
    normalizedPath === '/api/v1/auth/google/enrollment' ||
    normalizedPath === '/api/v1/auth/username-availability'
  );
}

export function createAuthJsonRoutesMiddleware():
  RequestHandler {
  const parseAuthJson = createAuthJsonMiddleware();

  return (request, response, next): void => {
    if (
      requiresStrictAuthJson(
        request.method,
        request.path,
      )
    ) {
      parseAuthJson(request, response, next);
      return;
    }

    next();
  };
}
