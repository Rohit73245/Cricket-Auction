import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { throwError } from 'rxjs';

import {
  AUTH_API_BASE_URL,
  AUTH_API_ENDPOINTS,
  normalizeAuthApiBaseUrl,
} from '../config/auth-api.config';

import {
  PRODUCTION_COORDINATED_AUTH,
  isLegacyAuthMutationEndpoint,
} from '../config/production-coordinated-auth.config';

/**
 * Application transport safeguard against accidental
 * direct HttpClient fallback to legacy session mutations.
 *
 * This is not a replacement for backend authorization.
 */
export function targetsLegacyAuthMutation(url: string, base: string): boolean {
  const trusted = new URL(normalizeAuthApiBaseUrl(base));

  let destination: URL;

  try {
    destination = new URL(url, `${trusted.origin}/`);
  } catch {
    return false;
  }

  if (destination.origin !== trusted.origin) {
    return false;
  }

  let pathname: string;

  try {
    pathname = decodeURIComponent(destination.pathname);
  } catch {
    return false;
  }

  pathname = pathname.replace(/\/+$/, '').toLowerCase();

  return Object.entries(AUTH_API_ENDPOINTS).some(
    ([key, endpoint]) =>
      isLegacyAuthMutationEndpoint(key) &&
      pathname === `${trusted.pathname}/${endpoint}`.toLowerCase(),
  );
}

export const productionAuthTransportInterceptor: HttpInterceptorFn = (request, next) => {
  if (!inject(PRODUCTION_COORDINATED_AUTH)) {
    return next(request);
  }

  const base = inject(AUTH_API_BASE_URL);

  const reject = () =>
    throwError(
      () =>
        new HttpErrorResponse({
          status: 400,
          statusText: 'Authentication transport unavailable',
        }),
    );

  try {
    if (targetsLegacyAuthMutation(request.urlWithParams, base)) {
      return reject();
    }
  } catch {
    return reject();
  }

  return next(request);
};
