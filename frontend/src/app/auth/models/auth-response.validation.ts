import type { UsernameAvailabilityResponse } from './auth.models';

import {
  isValidRegistrationFullName,
} from '../validation/registration-validation.policy';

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

/**
 * Recovery credentials are associated privately with validation
 * errors. They are never exposed as exception properties.
 *
 * A recovered credential is exclusively for session compensation,
 * never for establishing an authenticated session.
 */
const enrollmentRecoveryCredentials =
  new WeakMap<AuthResponseValidationError, string>();

function invalidEnrollmentAccount(
  accessToken: string,
): never {
  const error = new AuthResponseValidationError();

  enrollmentRecoveryCredentials.set(
    error,
    accessToken,
  );

  throw error;
}

/**
 * Consume a validated enrollment recovery credential once.
 * The caller must use it only for session-bound logout.
 */
export function takeEnrollmentRecoveryCredential(
  error: unknown,
): string | null {
  if (!(error instanceof AuthResponseValidationError)) {
    return null;
  }

  const credential =
    enrollmentRecoveryCredentials.get(error) ?? null;

  enrollmentRecoveryCredentials.delete(error);

  return credential;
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

    if (
      !descriptor ||
      !descriptor.enumerable ||
      !('value' in descriptor)
    ) {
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
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$(?![\s\S])/.test(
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

  if (
    !status ||
    !status.enumerable ||
    !('value' in status)
  ) {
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
      'fullName',
    ]);

    const fullName = record['fullName'];

    if (
      fullName !== null &&
      (
        !isValidRegistrationFullName(fullName) ||
        fullName.trim() !== fullName
      )
    ) {
      return invalid();
    }

    return {
      status: 'REGISTRATION_REQUIRED',
      token: googleSecret(record['token']),
      expiresAt: isoTimestamp(record['expiresAt']),
      fullName,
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

  let account: OwnAccountResponse;

  try {
    account = parseOwnAccountResponse(
      record['account'],
    );
  } catch (error) {
    if (error instanceof AuthResponseValidationError) {
      return invalidEnrollmentAccount(
        credentials.accessToken,
      );
    }

    throw error;
  }

  if (account.id !== credentials.userId) {
    return invalidEnrollmentAccount(
      credentials.accessToken,
    );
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

/**
 * Accept only an exact public availability response.
 */
export function parseUsernameAvailabilityResponse(
  value: unknown,
): UsernameAvailabilityResponse {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    throw new AuthResponseValidationError();
  }

  const prototype = Object.getPrototypeOf(value);

  if (
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    throw new AuthResponseValidationError();
  }

  const keys = Reflect.ownKeys(value);

  if (
    keys.length !== 1 ||
    keys[0] !== 'available'
  ) {
    throw new AuthResponseValidationError();
  }

  const descriptor = Object.getOwnPropertyDescriptor(
    value,
    'available',
  );

  if (
    !descriptor ||
    !descriptor.enumerable ||
    !Object.prototype.hasOwnProperty.call(
      descriptor,
      'value',
    ) ||
    typeof descriptor.value !== 'boolean'
  ) {
    throw new AuthResponseValidationError();
  }

  return Object.freeze({
    available: descriptor.value,
  });
}
