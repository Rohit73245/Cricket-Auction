import { InjectionToken } from '@angular/core';

/**
 * Local development default.
 *
 * Production deployments must explicitly provide the
 * HTTPS authentication API base URL.
 */
export const DEFAULT_AUTH_API_BASE_URL =
  'http://localhost:3000/api/v1/auth';

export class AuthApiConfigurationError extends Error {
  constructor() {
    super('Invalid authentication API configuration.');
    this.name = 'AuthApiConfigurationError';
  }
}

function invalidConfiguration(): never {
  throw new AuthApiConfigurationError();
}

/**
 * Validate the configured authentication API destination.
 *
 * Plain HTTP is permitted only for explicit local
 * development loopback hosts.
 */
export function normalizeAuthApiBaseUrl(
  value: unknown,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    /[\s\\\u0000-\u001f\u007f]/u.test(value) ||
    value.includes('?') ||
    value.includes('#') ||
    value.includes('%')
  ) {
    return invalidConfiguration();
  }

  if (
    !value.startsWith('http://') &&
    !value.startsWith('https://')
  ) {
    return invalidConfiguration();
  }

  let parsed: URL;

  try {
    parsed = new URL(value);
  } catch {
    return invalidConfiguration();
  }

  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    return invalidConfiguration();
  }

  const loopbackHosts = [
    'localhost',
    '127.0.0.1',
    '[::1]',
  ];

  if (
    parsed.protocol !== 'https:' &&
    !(
      parsed.protocol === 'http:' &&
      loopbackHosts.includes(parsed.hostname)
    )
  ) {
    return invalidConfiguration();
  }

  const pathname = parsed.pathname.endsWith('/')
    ? parsed.pathname.slice(0, -1)
    : parsed.pathname;

  if (pathname !== '/api/v1/auth') {
    return invalidConfiguration();
  }

  const normalized = `${parsed.origin}${pathname}`;

  if (
    value !== normalized &&
    value !== `${normalized}/`
  ) {
    return invalidConfiguration();
  }

  return normalized;
}

export const AUTH_API_BASE_URL =
  new InjectionToken<string>(
    'AUTH_API_BASE_URL',
    {
      providedIn: 'root',
      factory: () => DEFAULT_AUTH_API_BASE_URL,
    },
  );

export const AUTH_API_ENDPOINTS = Object.freeze({
  coordinatedContextPrepare: 'coordinated/context/prepare',
  coordinatedContextConfirm: 'coordinated/context/confirm',
  coordinatedPreparationPrepare: 'coordinated/operation/preparation-prepare',
  coordinatedPreparationStatus: 'coordinated/operation/preparation-status',
  coordinatedPreparationCancel: 'coordinated/operation/preparation-cancel',
  coordinatedOperationPrepare: 'coordinated/operation/prepare',
  coordinatedOperationConfirm: 'coordinated/operation/confirm',
  coordinatedOperationStatus: 'coordinated/operation/status',
  coordinatedOperationFinalizeFailure: 'coordinated/operation/finalize-failure',
  coordinatedGoogleSuccessorVerification: 'coordinated/google/enrollment/verify-successor',
  coordinatedAbandonmentStatus: 'coordinated/operation/abandonment-status',
  coordinatedOperationAbandon: 'coordinated/operation/abandon',
  coordinatedLogin: 'coordinated/login',
  coordinatedGoogleChallengeIssue: 'coordinated/google/challenge/issue',
  coordinatedGoogleChallengeAcknowledge: 'coordinated/google/challenge/acknowledge',
  coordinatedGoogleLogin: 'coordinated/google/login',
  coordinatedGoogleEnrollment: 'coordinated/google/enrollment',
  coordinatedGoogleEnrollmentContinue: 'coordinated/google/enrollment/continue',
  coordinatedSessionRefresh: 'coordinated/session/refresh',
  coordinatedSessionRestore: 'coordinated/session/restore',
  coordinatedAcknowledgedLoginRestore: 'coordinated/session/restore-acknowledged-login',
  coordinatedRestorationRecovery: 'coordinated/session/recover-restoration',
  coordinatedSessionRecover: 'coordinated/session/recover',
  coordinatedSessionAcknowledge: 'coordinated/session/acknowledge',
  coordinatedSessionReconcile: 'coordinated/session/reconcile',
  coordinatedSessionInspect: 'coordinated/session/inspect',
  coordinatedSessionInspectExpired: 'coordinated/session/inspect-expired',
  coordinatedLogoutPrepare: 'coordinated/logout/prepare',
  coordinatedLogoutConfirm: 'coordinated/logout/confirm',
  coordinatedLogoutPreparationStatus: 'coordinated/logout/preparation-status',
  coordinatedLogoutCancelPreparation: 'coordinated/logout/cancel-preparation',
  coordinatedLogoutExecute: 'coordinated/logout/execute',
  coordinatedLogoutRecoverReloaded: 'coordinated/logout/recover-reloaded',
  coordinatedLogoutResolveExpired: 'coordinated/logout/resolve-expired',
  coordinatedLogoutStatus: 'coordinated/logout/status',
  coordinatedLogoutAcknowledge: 'coordinated/logout/acknowledge',
  coordinatedRevocationReconcile: 'coordinated/revocation/reconcile',
  coordinatedRevocationReconcileExpired: 'coordinated/revocation/reconcile-expired',
  register: 'register',
  usernameAvailability: 'username-availability',
  login: 'login',
  refresh: 'refresh',
  logout: 'logout',
  sessionRecovery: 'session-recovery',
  me: 'me',
  verifyEmail: 'verify-email',
  resendVerification: 'resend-verification',
  forgotPassword: 'forgot-password',
  resetPassword: 'reset-password',
  googleChallenge: 'google/challenge',
  googleLogin: 'google/login',
  googleEnrollment: 'google/enrollment',
} as const);

export type AuthApiEndpoint =
  keyof typeof AUTH_API_ENDPOINTS;

/**
 * Construct URLs exclusively from the approved
 * authentication endpoint inventory.
 */
export function buildAuthApiUrl(
  baseUrl: unknown,
  endpoint: AuthApiEndpoint,
): string {
  const normalized =
    normalizeAuthApiBaseUrl(baseUrl);

  if (
    typeof endpoint !== 'string' ||
    !Object.prototype.hasOwnProperty.call(
      AUTH_API_ENDPOINTS,
      endpoint,
    )
  ) {
    return invalidConfiguration();
  }

  return `${normalized}/${AUTH_API_ENDPOINTS[endpoint]}`;
}
