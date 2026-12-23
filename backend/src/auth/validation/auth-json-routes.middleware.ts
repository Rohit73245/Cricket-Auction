import type { RequestHandler } from 'express';

import { createAuthJsonMiddleware } from './auth-json.middleware.js';

export function requiresStrictAuthJson(method: string, path: string): boolean {
  if (method !== 'POST') {
    return false;
  }

  const normalizedPath = path.toLowerCase().replace(/\/+$/, '');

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
    normalizedPath === '/api/v1/auth/username-availability' ||
    normalizedPath === '/api/v1/auth/coordinated/context/prepare' ||
    normalizedPath === '/api/v1/auth/coordinated/context/confirm' ||
    normalizedPath === '/api/v1/auth/coordinated/operation/prepare' ||
    normalizedPath === '/api/v1/auth/coordinated/operation/confirm' ||
    normalizedPath ===
      '/api/v1/auth/coordinated/operation/abandonment-status' ||
    normalizedPath === '/api/v1/auth/coordinated/operation/abandon' ||
    normalizedPath === '/api/v1/auth/coordinated/login' ||
    normalizedPath === '/api/v1/auth/coordinated/google/challenge/issue' ||
    normalizedPath ===
      '/api/v1/auth/coordinated/google/challenge/acknowledge' ||
    normalizedPath === '/api/v1/auth/coordinated/google/login' ||
    normalizedPath === '/api/v1/auth/coordinated/google/enrollment' ||
    normalizedPath === '/api/v1/auth/coordinated/google/enrollment/continue' ||
    normalizedPath === '/api/v1/auth/coordinated/session/refresh' ||
    normalizedPath === '/api/v1/auth/coordinated/session/restore' ||
    normalizedPath === '/api/v1/auth/coordinated/session/inspect' ||
    normalizedPath ===
      '/api/v1/auth/coordinated/session/restore-acknowledged-login' ||
    normalizedPath === '/api/v1/auth/coordinated/session/recover' ||
    normalizedPath === '/api/v1/auth/coordinated/operation/status' ||
    normalizedPath === '/api/v1/auth/coordinated/operation/finalize-failure' ||
    normalizedPath === '/api/v1/auth/coordinated/session/acknowledge' ||
    normalizedPath ===
      '/api/v1/auth/coordinated/google/enrollment/verify-successor' ||
    normalizedPath ===
      '/api/v1/auth/coordinated/operation/preparation-cancel' ||
    normalizedPath ===
      '/api/v1/auth/coordinated/operation/preparation-prepare' ||
    normalizedPath ===
      '/api/v1/auth/coordinated/operation/preparation-status' ||
    normalizedPath === '/api/v1/auth/coordinated/session/reconcile' ||
    normalizedPath === '/api/v1/auth/coordinated/session/recover-restoration' ||
    normalizedPath === '/api/v1/auth/coordinated/revocation/reconcile' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/prepare' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/confirm' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/execute' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/recover-reloaded' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/resolve-expired' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/status' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/acknowledge' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/preparation-status' ||
    normalizedPath === '/api/v1/auth/coordinated/logout/cancel-preparation'
  );
}

export function createAuthJsonRoutesMiddleware(): RequestHandler {
  const parseAuthJson = createAuthJsonMiddleware();

  return (request, response, next): void => {
    if (requiresStrictAuthJson(request.method, request.path)) {
      parseAuthJson(request, response, next);
      return;
    }

    next();
  };
}
