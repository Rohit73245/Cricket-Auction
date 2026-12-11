import type {
  AccessCredentialsResponse,
  ForgotPasswordResponse,
  GoogleAuthenticationResponse,
  GoogleChallengeResponse,
  GoogleEnrollmentResponse,
  OwnAccountResponse,
  ResendVerificationResponse,
  ResetPasswordResponse,
  VerifyEmailResponse,
} from './auth.models';

/**
 * A malformed authentication response must never expose
 * the original payload or any credential values.
 */
export class AuthResponseValidationError extends Error {
  constructor() {
    super('Invalid authentication response.');
    this.name = 'AuthResponseValidationError';
  }
}

type JsonRecord = Record<string, unknown>;

function invalid(): never {
  throw new AuthResponseValidationError();
}

function exactRecord(
  value: unknown,
  keys: readonly string[],
): JsonRecord {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return invalid();
  }

  const prototype = Object.getPrototypeOf(value);

  if (
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    return invalid();
  }

  const actualKeys = Reflect.ownKeys(value);

  if (
    actualKeys.length !== keys.length ||
    !keys.every((key) =>
      Object.prototype.hasOwnProperty.call(value, key),
    )
  ) {
    return invalid();
  }

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(
      value,
      key,
    );

    if (!descriptor || !('value' in descriptor)) {
      return invalid();
    }
  }

  return value as JsonRecord;
}

function nonEmptyString(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0
  ) {
    return invalid();
  }

  return value;
}

function googleSecret(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 43 ||
    !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value)
  ) {
    return invalid();
  }

  return value;
}

function uuid(value: unknown): string {
  const result = nonEmptyString(value);

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      result,
    )
  ) {
    return invalid();
  }

  return result;
}

function isoTimestamp(value: unknown): string {
  const result = nonEmptyString(value);

  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(
      result,
    )
  ) {
    return invalid();
  }

  const timestamp = Date.parse(result);

  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString() !== result
  ) {
    return invalid();
  }

  return result;
}

const ACCESS_KEYS = [
  'userId',
  'accessToken',
  'tokenType',
  'expiresIn',
] as const;

function readAccessCredentials(
  record: JsonRecord,
): AccessCredentialsResponse {
  const accessToken = nonEmptyString(record['accessToken']);

  if (accessToken.length > 4096) {
    return invalid();
  }


  if (
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
      accessToken,
    )
  ) {
    return invalid();
  }

  if (record['tokenType'] !== 'Bearer') {
    return invalid();
  }

  const expiresIn = record['expiresIn'];

  if (
    typeof expiresIn !== 'number' ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn < 60 ||
    expiresIn > 900
  ) {
    return invalid();
  }

  return {
    userId: uuid(record['userId']),
    accessToken,
    tokenType: 'Bearer',
    expiresIn,
  };
}

export function parseAccessCredentialsResponse(
  value: unknown,
): AccessCredentialsResponse {
  return readAccessCredentials(
    exactRecord(value, ACCESS_KEYS),
  );
}

export function parseOwnAccountResponse(
  value: unknown,
): OwnAccountResponse {
  const record = exactRecord(value, [
    'id',
    'fullName',
    'username',
    'email',
    'emailVerified',
    'createdAt',
    'updatedAt',
  ]);

  const emailVerified = record['emailVerified'];

  if (typeof emailVerified !== 'boolean') {
    return invalid();
  }

  return {
    id: uuid(record['id']),
    fullName: nonEmptyString(record['fullName']),
    username: nonEmptyString(record['username']),
    email: nonEmptyString(record['email']),
    emailVerified,
    createdAt: isoTimestamp(record['createdAt']),
    updatedAt: isoTimestamp(record['updatedAt']),
  };
}

export function parseVerifyEmailResponse(
  value: unknown,
): VerifyEmailResponse {
  const record = exactRecord(value, ['verified']);

  if (record['verified'] !== true) {
    return invalid();
  }

  return { verified: true };
}

function parseMessageResponse(
  value: unknown,
): { readonly message: string } {
  const record = exactRecord(value, ['message']);

  return {
    message: nonEmptyString(record['message']),
  };
}

export function parseResendVerificationResponse(
  value: unknown,
): ResendVerificationResponse {
  return parseMessageResponse(value);
}

export function parseForgotPasswordResponse(
  value: unknown,
): ForgotPasswordResponse {
  return parseMessageResponse(value);
}

export function parseResetPasswordResponse(
  value: unknown,
): ResetPasswordResponse {
  const record = exactRecord(value, ['reset']);

  if (record['reset'] !== true) {
    return invalid();
  }

  return { reset: true };
}

export function parseGoogleChallengeResponse(
  value: unknown,
): GoogleChallengeResponse {
  const record = exactRecord(value, [
    'nonce',
    'expiresAt',
  ]);

  return {
    nonce: googleSecret(record['nonce']),
    expiresAt: isoTimestamp(record['expiresAt']),
  };
}

export function parseGoogleAuthenticationResponse(
  value: unknown,
): GoogleAuthenticationResponse {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return invalid();
  }

  const status = Object.getOwnPropertyDescriptor(
    value,
    'status',
  );

  if (!status || !('value' in status)) {
    return invalid();
  }

  if (status.value === 'AUTHENTICATED') {
    const record = exactRecord(value, [
      'status',
      ...ACCESS_KEYS,
    ]);

    return {
      status: 'AUTHENTICATED',
      ...readAccessCredentials(record),
    };
  }

  if (status.value === 'REGISTRATION_REQUIRED') {
    const record = exactRecord(value, [
      'status',
      'token',
      'expiresAt',
    ]);

    return {
      status: 'REGISTRATION_REQUIRED',
      token: googleSecret(record['token']),
      expiresAt: isoTimestamp(record['expiresAt']),
    };
  }

  return invalid();
}

export function parseGoogleEnrollmentResponse(
  value: unknown,
): GoogleEnrollmentResponse {
  const record = exactRecord(value, [
    'status',
    ...ACCESS_KEYS,
    'account',
  ]);

  if (record['status'] !== 'AUTHENTICATED') {
    return invalid();
  }

  const credentials = readAccessCredentials(record);

  const account = parseOwnAccountResponse(
    record['account'],
  );

  if (account.id !== credentials.userId) {
    return invalid();
  }

  return {
    status: 'AUTHENTICATED',
    ...credentials,
    account,
  };
}

/**
 * Angular represents an empty HTTP response body as null.
 */
export function parseLogoutResponse(
  value: unknown,
): void {
  if (value !== null) {
    return invalid();
  }
}
