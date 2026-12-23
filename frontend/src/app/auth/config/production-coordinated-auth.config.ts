import { InjectionToken } from '@angular/core';

/**
 * Explicit application-provider activation.
 *
 * Isolated compatibility callers retain their existing
 * legacy contracts until coordinated routing is enabled.
 *
 * When enabled, coordinated authentication transport
 * must never fall back to legacy mutation endpoints.
 */
export const PRODUCTION_COORDINATED_AUTH = new InjectionToken<boolean>(
  'PRODUCTION_COORDINATED_AUTH',
  {
    providedIn: 'root',
    factory: () => false,
  },
);


/**
 * Legacy session-establishing and session-mutating endpoints
 * remain available only to isolated compatibility callers.
 *
 * Ordinary account registration, account retrieval, email
 * verification and password reset retain their existing contracts.
 */
const LEGACY_SESSION_MUTATION_ENDPOINTS: ReadonlySet<string> =
  new Set([
    'login',
    'refresh',
    'logout',
    'sessionRecovery',
    'googleChallenge',
    'googleLogin',
    'googleEnrollment',
  ]);

export function isLegacyAuthMutationEndpoint(
  endpoint: string,
): boolean {
  return LEGACY_SESSION_MUTATION_ENDPOINTS.has(endpoint);
}
