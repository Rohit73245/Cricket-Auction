import {
  HttpErrorResponse,
  type HttpInterceptorFn,
} from '@angular/common/http';

import { inject } from '@angular/core';

import {
  defer,
  switchMap,
  throwError,
} from 'rxjs';

import {
  AUTH_API_BASE_URL,
  normalizeAuthApiBaseUrl,
} from '../config/auth-api.config';

import {
  AuthSessionService,
} from '../services/auth-session.service';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  SessionValidationRestrictionService,
} from '../services/session-validation-restriction.service';

import {
  AUTH_REQUIRED,
} from './auth-request.context';

import {
  isTrustedProtectedApiDestination,
} from './auth-api-destination.policy';

function authenticationFailure(
  status: 400 | 401,
): HttpErrorResponse {
  return new HttpErrorResponse({
    status,
    statusText: status === 400
      ? 'Invalid protected request'
      : 'Authentication required',
  });
}

/**
 * Attaches access credentials only to explicitly
 * protected requests targeting the trusted API.
 *
 * Authentication transport requests remain independent.
 * No automatic HTTP retries or mutation replay.
 */
export const authInterceptor: HttpInterceptorFn =
  (request, next) => {
    if (
      request.context.get(AUTH_REQUIRED) !== true
    ) {
      return next(request);
    }

    const configuredBase = inject(
      AUTH_API_BASE_URL,
    );

    let baseUrl: string;

    try {
      baseUrl = normalizeAuthApiBaseUrl(
        configuredBase,
      );
    } catch {
      return throwError(
        () => authenticationFailure(400),
      );
    }

    if (
      !isTrustedProtectedApiDestination(
        request.urlWithParams,
        baseUrl,
      ) ||
      request.headers.has('Authorization')
    ) {
      return throwError(
        () => authenticationFailure(400),
      );
    }

    const session = inject(AuthSessionService);
    const state = inject(AuthStateService);

    const restriction = inject(
      SessionValidationRestrictionService,
    );

    const initialLifecycle =
      state.getSessionLifecycleId();

    return defer(async () => {
      if (
        initialLifecycle === null ||
        state.status() !== 'AUTHENTICATED' ||
        state.getSessionLifecycleId() !==
          initialLifecycle ||
        session.isExclusiveOperationPending() ||
        restriction.isRestricted(initialLifecycle)
      ) {
        throw authenticationFailure(401);
      }

      let token: string | null;

      try {
        token = await session.getValidAccessToken();
      } catch {
        throw authenticationFailure(401);
      }

      if (
        typeof token !== 'string' ||
        token.length > 4096 ||
        !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
          .test(token) ||
        state.status() !== 'AUTHENTICATED' ||
        state.getSessionLifecycleId() !==
          initialLifecycle ||
        state.getAccessToken() !== token ||
        session.isExclusiveOperationPending() ||
        restriction.isRestricted(initialLifecycle)
      ) {
        throw authenticationFailure(401);
      }

      return token;
    }).pipe(
      switchMap((token) => {
        if (
          state.status() !== 'AUTHENTICATED' ||
          state.getSessionLifecycleId() !==
            initialLifecycle ||
          state.getAccessToken() !== token ||
          session.isExclusiveOperationPending() ||
        restriction.isRestricted(initialLifecycle)
        ) {
          return throwError(
            () => authenticationFailure(401),
          );
        }

        return next(
          request.clone({
            redirect: 'error',
            setHeaders: {
              Authorization: `Bearer ${token}`,
            },
          }),
        );
      }),
    );
  };
