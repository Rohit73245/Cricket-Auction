export const AUTH_RATE_LIMIT_WINDOW = Object.freeze({
  ONE_MINUTE_MS: 60_000,
  FIFTEEN_MINUTES_MS: 900_000,
});

export type AuthRateLimitOperation =
  | 'registration'
  | 'login'
  | 'googleAuthentication'
  | 'forgotPassword'
  | 'resetPassword'
  | 'resendVerification'
  | 'verifyEmail'
  | 'refreshToken'
  | 'logout'
  | 'ownAccount'
  | 'usernameAvailability'
  | 'coordinatedContextPrepare'
  | 'coordinatedContextConfirm'
  | 'coordinatedOperationPrepare'
  | 'coordinatedOperationConfirm';

export interface AuthIpRateLimitPolicy {
  readonly limit: number;
  readonly ttl: number;
  readonly blockDuration: number;
}

function createIpPolicy(
  limit: number,
  ttl: number,
): AuthIpRateLimitPolicy {
  return Object.freeze({
    limit,
    ttl,
    blockDuration: 0,
  });
}

const FIFTEEN_MINUTES =
  AUTH_RATE_LIMIT_WINDOW.FIFTEEN_MINUTES_MS;

const ONE_MINUTE =
  AUTH_RATE_LIMIT_WINDOW.ONE_MINUTE_MS;

export const AUTH_IP_RATE_LIMITS = Object.freeze({
  registration: createIpPolicy(
    20,
    FIFTEEN_MINUTES,
  ),

  login: createIpPolicy(
    50,
    FIFTEEN_MINUTES,
  ),

  googleAuthentication: createIpPolicy(
    50,
    FIFTEEN_MINUTES,
  ),

  forgotPassword: createIpPolicy(
    15,
    FIFTEEN_MINUTES,
  ),

  resetPassword: createIpPolicy(
    20,
    FIFTEEN_MINUTES,
  ),

  resendVerification: createIpPolicy(
    15,
    FIFTEEN_MINUTES,
  ),

  verifyEmail: createIpPolicy(
    30,
    FIFTEEN_MINUTES,
  ),

  refreshToken: createIpPolicy(
    120,
    ONE_MINUTE,
  ),

  logout: createIpPolicy(
    120,
    ONE_MINUTE,
  ),

  ownAccount: createIpPolicy(
    120,
    ONE_MINUTE,
  ),
  usernameAvailability: createIpPolicy(
    30,
    ONE_MINUTE,
  ),
  coordinatedContextPrepare: createIpPolicy(
    30,
    FIFTEEN_MINUTES,
  ),

  coordinatedContextConfirm: createIpPolicy(
    120,
    ONE_MINUTE,
  ),

  coordinatedOperationPrepare: createIpPolicy(
    120,
    ONE_MINUTE,
  ),

  coordinatedOperationConfirm: createIpPolicy(
    120,
    ONE_MINUTE,
  ),

} satisfies Record<
  AuthRateLimitOperation,
  AuthIpRateLimitPolicy
>);

export interface AuthIndividualRateLimitPolicy {
  readonly limit: number;
  readonly ttl: number;
  readonly scope: 'account' | 'session';
  readonly count: 'failedAttempts' | 'requests';
}

function createIndividualPolicy(
  limit: number,
  ttl: number,
  scope: AuthIndividualRateLimitPolicy['scope'],
  count: AuthIndividualRateLimitPolicy['count'],
): AuthIndividualRateLimitPolicy {
  return Object.freeze({
    limit,
    ttl,
    scope,
    count,
  });
}

// Policy definitions only. Enforcement belongs to the
// corresponding authentication and session services.
export const AUTH_INDIVIDUAL_RATE_LIMITS =
  Object.freeze({
    login: createIndividualPolicy(
      10,
      FIFTEEN_MINUTES,
      'account',
      'failedAttempts',
    ),

    forgotPassword: createIndividualPolicy(
      3,
      FIFTEEN_MINUTES,
      'account',
      'requests',
    ),

    resetPassword: createIndividualPolicy(
      5,
      FIFTEEN_MINUTES,
      'account',
      'requests',
    ),

    resendVerification: createIndividualPolicy(
      3,
      FIFTEEN_MINUTES,
      'account',
      'requests',
    ),

    verifyEmail: createIndividualPolicy(
      10,
      FIFTEEN_MINUTES,
      'account',
      'requests',
    ),

    refreshToken: createIndividualPolicy(
      30,
      ONE_MINUTE,
      'session',
      'requests',
    ),
  });

export const AUTH_EMAIL_COOLDOWN_MS = ONE_MINUTE;

export const AUTH_RATE_LIMIT_MESSAGE =
  'Too many requests. Please try again later.';

export function getAuthIpRateLimit(
  operation: AuthRateLimitOperation,
): AuthIpRateLimitPolicy {
  if (
    !Object.hasOwn(
      AUTH_IP_RATE_LIMITS,
      operation,
    )
  ) {
    throw new TypeError(
      'Invalid authentication rate limit operation.',
    );
  }

  return AUTH_IP_RATE_LIMITS[operation];
}
