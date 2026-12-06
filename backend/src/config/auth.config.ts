export type AppEnvironment =
  | 'development'
  | 'test'
  | 'production';

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user: string;
  readonly password: string;
  readonly from: string;
}

export interface AuthConfig {
  readonly environment: AppEnvironment;
  readonly port: number;
  readonly frontendOrigin: string;

  readonly jwt: {
    readonly secret: string;
    readonly issuer: string;
    readonly audience: string;
    readonly accessTokenTtlSeconds: number;
  };

  readonly refreshTokenTtlSeconds: number;
  readonly emailVerificationTtlSeconds: number;
  readonly passwordResetTtlSeconds: number;

  readonly cookie: {
    readonly secure: boolean;
    readonly httpOnly: true;
    readonly sameSite: 'lax';
  };

  readonly google: {
    readonly clientId: string;
  } | null;

  readonly smtp: SmtpConfig | null;
}

type EnvironmentVariables = Readonly<
  Record<string, string | undefined>
>;

export class AuthConfigurationError extends Error {
  constructor(variable: string, reason: string) {
    super(
      `Invalid authentication configuration: ${variable} ${reason}`,
    );

    this.name = 'AuthConfigurationError';
  }
}

function fail(
  variable: string,
  reason: string,
): never {
  throw new AuthConfigurationError(variable, reason);
}

function optional(
  env: EnvironmentVariables,
  key: string,
): string | undefined {
  const value = env[key]?.trim();

  return value || undefined;
}

function required(
  env: EnvironmentVariables,
  key: string,
): string {
  return optional(env, key)
    ?? fail(key, 'is required.');
}

function integer(
  env: EnvironmentVariables,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = optional(env, key);

  if (raw === undefined) {
    return fallback;
  }

  if (!/^[0-9]+$/.test(raw)) {
    fail(key, 'must be a valid integer.');
  }

  const value = Number(raw);

  if (
    !Number.isSafeInteger(value)
    || value < min
    || value > max
  ) {
    fail(
      key,
      `must be between ${min} and ${max}.`,
    );
  }

  return value;
}

function boolean(
  env: EnvironmentVariables,
  key: string,
  fallback: boolean,
): boolean {
  const raw = optional(env, key);

  if (raw === undefined) {
    return fallback;
  }

  if (raw === 'true') {
    return true;
  }

  if (raw === 'false') {
    return false;
  }

  return fail(key, 'must be true or false.');
}

function environment(
  env: EnvironmentVariables,
): AppEnvironment {
  const value =
    optional(env, 'NODE_ENV') ?? 'development';

  if (
    value === 'development'
    || value === 'test'
    || value === 'production'
  ) {
    return value;
  }

  return fail(
    'NODE_ENV',
    'must be development, test or production.',
  );
}

function frontendOrigin(
  env: EnvironmentVariables,
  production: boolean,
): string {
  const raw =
    optional(env, 'FRONTEND_URL')
    ?? (
      production
        ? fail('FRONTEND_URL', 'is required.')
        : 'http://localhost:4200'
    );

  if (!/^https?:\/\/[^/?#\\\s]+\/?$/i.test(raw)) {
    fail(
      'FRONTEND_URL',
      'must contain only an HTTP or HTTPS origin.',
    );
  }

  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    return fail(
      'FRONTEND_URL',
      'must be a valid absolute URL.',
    );
  }

  if (
    !['http:', 'https:'].includes(url.protocol)
    || url.username
    || url.password
    || url.pathname !== '/'
    || url.search
    || url.hash
  ) {
    fail(
      'FRONTEND_URL',
      'must contain only an HTTP or HTTPS origin.',
    );
  }

  if (production && url.protocol !== 'https:') {
    fail(
      'FRONTEND_URL',
      'must use HTTPS in production.',
    );
  }

  return url.origin;
}

function jwtSecret(
  env: EnvironmentVariables,
): string {
  const value = required(env, 'AUTH_JWT_SECRET');

  if (!/^[a-fA-F0-9]{128}$/.test(value)) {
    fail(
      'AUTH_JWT_SECRET',
      'must be a 64-byte hexadecimal secret.',
    );
  }

  const normalized = value.toLowerCase();

  const repeatedPattern = Array.from(
    { length: 64 },
    (_, index) => index + 1,
  ).some((length) =>
    normalized.length % length === 0
    && normalized.slice(0, length)
      .repeat(normalized.length / length) === normalized,
  );

  if (
    new Set(normalized).size < 8
    || repeatedPattern
  ) {
    fail(
      'AUTH_JWT_SECRET',
      'must not be an obvious repeated pattern.',
    );
  }

  return value;
}

function smtpConfig(
  env: EnvironmentVariables,
): SmtpConfig | null {
  const keys = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'MAIL_FROM',
  ] as const;

  const configured = keys.some(
    (key) => optional(env, key) !== undefined,
  );

  if (!configured) {
    return null;
  }

  const host = required(env, 'SMTP_HOST');
  const user = required(env, 'SMTP_USER');
  const from = required(env, 'MAIL_FROM');

  const password = env['SMTP_PASSWORD'];

  if (!password || !password.trim()) {
    return fail('SMTP_PASSWORD', 'is required.');
  }

  required(env, 'SMTP_PORT');
  required(env, 'SMTP_SECURE');

  return Object.freeze({
    host,
    port: integer(env, 'SMTP_PORT', 587, 1, 65535),
    secure: boolean(env, 'SMTP_SECURE', false),
    user,
    password,
    from,
  });
}

export function parseAuthConfig(
  env: EnvironmentVariables,
): AuthConfig {
  const appEnvironment = environment(env);
  const production = appEnvironment === 'production';

  const secureCookie = boolean(
    env,
    'AUTH_COOKIE_SECURE',
    production,
  );

  if (production && !secureCookie) {
    fail(
      'AUTH_COOKIE_SECURE',
      'must be true in production.',
    );
  }

  const googleClientId = optional(
    env,
    'GOOGLE_CLIENT_ID',
  );

  if (
    googleClientId
    && !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/
      .test(googleClientId)
  ) {
    fail(
      'GOOGLE_CLIENT_ID',
      'must be a valid Google OAuth client ID.',
    );
  }

  const accessTokenTtlSeconds = integer(
    env,
    'AUTH_ACCESS_TOKEN_TTL_SECONDS',
    900,
    60,
    900,
  );

  const refreshTokenTtlSeconds = integer(
    env,
    'AUTH_REFRESH_TOKEN_TTL_SECONDS',
    2592000,
    3600,
    2592000,
  );

  return Object.freeze({
    environment: appEnvironment,

    port: integer(env, 'PORT', 3000, 1, 65535),

    frontendOrigin: frontendOrigin(
      env,
      production,
    ),

    jwt: Object.freeze({
      secret: jwtSecret(env),

      issuer:
        optional(env, 'AUTH_JWT_ISSUER')
        ?? 'cricket-auction-api',

      audience:
        optional(env, 'AUTH_JWT_AUDIENCE')
        ?? 'cricket-auction-web',

      accessTokenTtlSeconds,
    }),

    refreshTokenTtlSeconds,

    emailVerificationTtlSeconds: integer(
      env,
      'AUTH_EMAIL_VERIFICATION_TTL_SECONDS',
      86400,
      60,
      86400,
    ),

    passwordResetTtlSeconds: integer(
      env,
      'AUTH_PASSWORD_RESET_TTL_SECONDS',
      900,
      60,
      900,
    ),

    cookie: Object.freeze({
      secure: secureCookie,
      httpOnly: true as const,
      sameSite: 'lax' as const,
    }),

    google: googleClientId
      ? Object.freeze({
          clientId: googleClientId,
        })
      : null,

    smtp: smtpConfig(env),
  });
}
