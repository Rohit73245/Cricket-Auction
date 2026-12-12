import {
  HttpContext,
  HttpContextToken,
} from '@angular/common/http';

/**
 * Explicitly opts a request into protected API
 * authentication.
 *
 * Public requests remain unauthenticated by default.
 * The interceptor must independently validate the
 * destination before attaching credentials.
 */
export const AUTH_REQUIRED =
  new HttpContextToken<boolean>(() => false);

/**
 * Creates a fresh authentication context.
 *
 * Contexts are not shared between unrelated requests.
 */
export function authenticatedRequestContext(): HttpContext {
  return new HttpContext().set(
    AUTH_REQUIRED,
    true,
  );
}
