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


const COORDINATED_OPERATION_KINDS = [
  'EMAIL_LOGIN',
  'GOOGLE_CHALLENGE',
  'GOOGLE_LOGIN',
  'GOOGLE_ENROLLMENT',
  'SESSION_REFRESH',
  'SESSION_RESTORE',
] as const;

export type CoordinatedOperationKind =
  typeof COORDINATED_OPERATION_KINDS[number];

function coordinatedSlot(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 64 ||
    /[^0-9a-f]/.test(value)
  ) {
    return invalid();
  }

  return value;
}

function coordinatedRevision(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 19 ||
    !/^(0|[1-9][0-9]*)$(?![\s\S])/.test(value) ||
    BigInt(value) > 9223372036854775807n
  ) {
    return invalid();
  }

  return value;
}

function coordinatedKind(
  value: unknown,
): CoordinatedOperationKind {
  for (const kind of COORDINATED_OPERATION_KINDS) {
    if (value === kind) {
      return kind;
    }
  }

  return invalid();
}

export function parseCoordinatedContextResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'contextSlot',
    'contextRevision',
    'expiresAt',
  ]);

  return Object.freeze({
    contextSlot: coordinatedSlot(record['contextSlot']),
    contextRevision:
      coordinatedRevision(record['contextRevision']),
    expiresAt: isoTimestamp(record['expiresAt']),
  });
}

export function parseCoordinatedOperationResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'operationId',
    'kind',
    'operationSlot',
    'expiresAt',
  ]);

  return Object.freeze({
    operationId: uuid(record['operationId']),
    kind: coordinatedKind(record['kind']),
    operationSlot: coordinatedSlot(record['operationSlot']),
    expiresAt: isoTimestamp(record['expiresAt']),
  });
}

export function parseCoordinatedConfirmationResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'operationId',
    'confirmed',
  ]);

  if (record['confirmed'] !== true) {
    return invalid();
  }

  return Object.freeze({
    operationId: uuid(record['operationId']),
    confirmed: true as const,
  });
}

const COORDINATED_STATUS_OUTCOMES = [
  'PENDING',
  'SESSION_COMMITTED',
  'ACCOUNT_COMMITTED',
  'REPLAY_REVOKED',
  'ACKNOWLEDGED',
  'RECOVERED',
  'HANDED_OFF',
  'SUPERSEDED',
  'FAILED',
] as const;

const COORDINATED_RECOVERY_OUTCOMES = [
  'RECOVERED',
  'CONTINUE_ENROLLMENT',
  'ACKNOWLEDGEMENT_REQUIRED',
] as const;

function coordinatedOutcome<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T {
  for (const outcome of allowed) {
    if (value === outcome) {
      return outcome;
    }
  }

  return invalid();
}

/**
 * Strict status evidence originating from an authenticated
 * operation record. Failure finalization retains its
 * independent response contract.
 */
export function parseAuthoritativeCoordinatedStatusResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'outcome',
    'contextRevision',
    'originalRevision',
  ]);

  const outcome = coordinatedOutcome(
    record['outcome'],
    COORDINATED_STATUS_OUTCOMES,
  );

  const contextRevision =
    coordinatedRevision(record['contextRevision']);

  const originalRevision =
    coordinatedRevision(record['originalRevision']);

  const original = BigInt(originalRevision);
  const current = BigInt(contextRevision);
  const advance = current - original;

  if (
    original < 1n ||
    current < original ||
    (
      (
        outcome === 'PENDING' ||
        outcome === 'FAILED' ||
        outcome === 'ACCOUNT_COMMITTED' ||
        outcome === 'HANDED_OFF'
      ) &&
      advance !== 0n
    ) ||
    (
      (
        outcome === 'SESSION_COMMITTED' ||
        outcome === 'ACKNOWLEDGED' ||
        outcome === 'REPLAY_REVOKED'
      ) &&
      advance !== 1n
    ) ||
    (
      outcome === 'RECOVERED' &&
      advance !== 1n &&
      advance !== 2n
    ) ||
    (outcome === 'SUPERSEDED' && advance === 0n)
  ) {
    return invalid();
  }

  return Object.freeze({
    outcome,
    contextRevision,
    originalRevision,
  });
}

export function parseCoordinatedStatusResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'outcome',
    'contextRevision',
  ]);

  const outcome = coordinatedOutcome(
    record['outcome'],
    COORDINATED_STATUS_OUTCOMES,
  );

  const contextRevision =
    coordinatedRevision(record['contextRevision']);

  if (
    outcome === 'FAILED' &&
    BigInt(contextRevision) < 1n
  ) {
    return invalid();
  }

  return Object.freeze({
    outcome,
    contextRevision,
  });
}

/**
 * A failure-finalization response is not a session,
 * acknowledgement, recovery or generic status response.
 */
export function parseCoordinatedFailureResponse(
  value: unknown,
  expectedContextRevision: string,
) {
  const expected =
    coordinatedRevision(expectedContextRevision);

  const record = exactRecord(value, [
    'outcome',
    'contextRevision',
  ]);

  const revision =
    coordinatedRevision(record['contextRevision']);

  if (
    record['outcome'] !== 'FAILED' ||
    revision !== expected ||
    BigInt(revision) < 1n
  ) {
    return invalid();
  }

  return Object.freeze({
    outcome: 'FAILED' as const,
    contextRevision: revision,
  });
}

export function parseCoordinatedRecoveryResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'outcome',
    'contextRevision',
  ]);

  return Object.freeze({
    outcome: coordinatedOutcome(
      record['outcome'],
      COORDINATED_RECOVERY_OUTCOMES,
    ),
    contextRevision:
      coordinatedRevision(record['contextRevision']),
  });
}

export function parseCoordinatedAcknowledgementResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'acknowledged',
    'outcome',
  ]);

  if (record['acknowledged'] !== true) {
    return invalid();
  }

  return Object.freeze({
    acknowledged: true as const,
    outcome: coordinatedOutcome(
      record['outcome'],
      ['SESSION', 'REVOKED'] as const,
    ),
  });
}

export function parseCoordinatedSessionResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    ...ACCESS_KEYS,
    'sessionId',
    'sessionCreatedAt',
    'sessionExpiresAt',
    'refreshCookieSlot',
    'refreshGeneration',
    'contextRevision',
  ]);

  const sessionCreatedAt =
    isoTimestamp(record['sessionCreatedAt']);

  const sessionExpiresAt =
    isoTimestamp(record['sessionExpiresAt']);

  if (
    Date.parse(sessionExpiresAt) -
    Date.parse(sessionCreatedAt) !== 2592000000
  ) {
    return invalid();
  }

  return Object.freeze({
    ...readAccessCredentials(record),
    sessionId: uuid(record['sessionId']),
    sessionCreatedAt,
    sessionExpiresAt,
    refreshCookieSlot:
      coordinatedSlot(record['refreshCookieSlot']),
    refreshGeneration:
      coordinatedRevision(record['refreshGeneration']),
    contextRevision:
      coordinatedRevision(record['contextRevision']),
  });
}


export function parseCoordinatedGoogleChallengeResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'operationId',
    'challengeSlot',
    'nonce',
    'expiresAt',
  ]);

  return Object.freeze({
    operationId: uuid(record['operationId']),
    challengeSlot: coordinatedSlot(record['challengeSlot']),
    nonce: googleSecret(record['nonce']),
    expiresAt: isoTimestamp(record['expiresAt']),
  });
}

export function parseCoordinatedGoogleChallengeAcknowledgementResponse(
  value: unknown,
) {
  const record = exactRecord(value, ['acknowledged']);

  if (record['acknowledged'] !== true) {
    return invalid();
  }

  return Object.freeze({
    acknowledged: true as const,
  });
}

export function parseCoordinatedGoogleAuthenticationResponse(
  value: unknown,
) {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return invalid();
  }

  const descriptor = Object.getOwnPropertyDescriptor(
    value,
    'status',
  );

  if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
    return invalid();
  }

  if (descriptor.value === 'AUTHENTICATED') {
    const record = exactRecord(value, [
      'status',
      'session',
    ]);

    return Object.freeze({
      status: 'AUTHENTICATED' as const,
      session: parseCoordinatedSessionResponse(
        record['session'],
      ),
    });
  }

  if (descriptor.value !== 'REGISTRATION_REQUIRED') {
    return invalid();
  }

  const record = exactRecord(value, [
    'status',
    'enrollment',
  ]);

  const enrollment = exactRecord(record['enrollment'], [
    'operationId',
    'operationSlot',
    'operationExpiresAt',
    'enrollmentSlot',
    'enrollmentExpiresAt',
    'token',
    'fullName',
  ]);

  const operationSlot =
    coordinatedSlot(enrollment['operationSlot']);

  const enrollmentSlot =
    coordinatedSlot(enrollment['enrollmentSlot']);

  const operationExpiresAt =
    isoTimestamp(enrollment['operationExpiresAt']);

  const enrollmentExpiresAt =
    isoTimestamp(enrollment['enrollmentExpiresAt']);

  const fullName = enrollment['fullName'];

  if (
    operationSlot === enrollmentSlot ||
    Date.parse(enrollmentExpiresAt) >
      Date.parse(operationExpiresAt) ||
    (
      fullName !== null &&
      (
        !isValidRegistrationFullName(fullName) ||
        fullName.trim() !== fullName
      )
    )
  ) {
    return invalid();
  }

  return Object.freeze({
    status: 'REGISTRATION_REQUIRED' as const,
    enrollment: Object.freeze({
      operationId: uuid(enrollment['operationId']),
      operationSlot,
      operationExpiresAt,
      enrollmentSlot,
      enrollmentExpiresAt,
      token: googleSecret(enrollment['token']),
      fullName,
    }),
  });
}


function abandonmentOperationId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  ) {
    return invalid();
  }

  return value;
}

export function parseCoordinatedAbandonmentStatusResponse(
  value: unknown,
) {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return invalid();
  }

  const descriptor = Object.getOwnPropertyDescriptor(
    value,
    'outcome',
  );

  if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
    return invalid();
  }

  if (descriptor.value === 'NONE') {
    exactRecord(value, ['outcome']);

    return Object.freeze({
      outcome: 'NONE' as const,
    });
  }

  if (descriptor.value !== 'ABANDONABLE') {
    return invalid();
  }

  const record = exactRecord(value, [
    'outcome',
    'operationId',
    'kind',
    'expiresAt',
  ]);

  const kind = record['kind'];

  if (
    kind !== 'EMAIL_LOGIN' &&
    kind !== 'GOOGLE_CHALLENGE' &&
    kind !== 'GOOGLE_LOGIN' &&
    kind !== 'SESSION_REFRESH' &&
    kind !== 'SESSION_RESTORE'
  ) {
    return invalid();
  }

  return Object.freeze({
    outcome: 'ABANDONABLE' as const,
    operationId: abandonmentOperationId(record['operationId']),
    kind,
    expiresAt: isoTimestamp(record['expiresAt']),
  });
}

export function parseCoordinatedAbandonmentResponse(
  value: unknown,
  expectedOperationId: string,
) {
  const record = exactRecord(value, [
    'operationId',
    'cancelled',
  ]);

  const operationId = abandonmentOperationId(
    record['operationId'],
  );

  if (
    operationId !== expectedOperationId ||
    record['cancelled'] !== true
  ) {
    return invalid();
  }

  return Object.freeze({
    operationId,
    cancelled: true as const,
  });
}


export function parseCoordinatedPreparationStatusResponse(
  value: unknown,
  expectedRequestId: string,
) {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  ) {
    return invalid();
  }

  const descriptor = Object.getOwnPropertyDescriptor(
    value,
    'outcome',
  );

  if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
    return invalid();
  }

  const outcome: unknown = descriptor.value;

  if (outcome === 'ABANDONABLE') {
    const record = exactRecord(value, [
      'requestId',
      'outcome',
      'operationId',
      'expiresAt',
    ]);

    const requestId = abandonmentOperationId(record['requestId']);

    if (requestId !== expectedRequestId) {
      return invalid();
    }

    return Object.freeze({
      requestId,
      outcome: 'ABANDONABLE' as const,
      operationId: abandonmentOperationId(record['operationId']),
      expiresAt: isoTimestamp(record['expiresAt']),
    });
  }

  if (outcome !== 'NOT_RECORDED' && outcome !== 'CANCELLED') {
    return invalid();
  }

  const record = exactRecord(value, ['requestId', 'outcome']);
  const requestId = abandonmentOperationId(record['requestId']);

  if (requestId !== expectedRequestId) {
    return invalid();
  }

  return Object.freeze({ requestId, outcome });
}

export function parseCoordinatedPreparationCancellationResponse(
  value: unknown,
  expectedRequestId: string,
) {
  const record = exactRecord(value, [
    'requestId',
    'cancelled',
  ]);

  const requestId = abandonmentOperationId(record['requestId']);

  if (
    requestId !== expectedRequestId ||
    record['cancelled'] !== true
  ) {
    return invalid();
  }

  return Object.freeze({
    requestId,
    cancelled: true as const,
  });
}


/**
 * Durable preparation responses contain only non-secret references.
 * The request identifier and operation kind must match the request.
 */
export function parseDurablePreparationResponse(
  value: unknown,
  expectedRequestId: string,
  expectedKind: Exclude<CoordinatedOperationKind, 'GOOGLE_ENROLLMENT'>,
) {
  const record = exactRecord(value, [
    'requestId',
    'operationId',
    'kind',
    'operationSlot',
    'expiresAt',
  ]);

  const requestId = record['requestId'];

  if (
    typeof requestId !== 'string' ||
    requestId.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId) ||
    requestId !== expectedRequestId
  ) {
    return invalid();
  }

  const operation = parseCoordinatedOperationResponse({
    operationId: record['operationId'],
    kind: record['kind'],
    operationSlot: record['operationSlot'],
    expiresAt: record['expiresAt'],
  });

  if (
    operation.kind === 'GOOGLE_ENROLLMENT' ||
    operation.kind !== expectedKind ||
    operation.operationId !== operation.operationId.toLowerCase() ||
    operation.operationId === requestId
  ) {
    return invalid();
  }

  return Object.freeze({
    requestId,
    ...operation,
    kind: operation.kind,
  });
}


export function parseCoordinatedGoogleSuccessorVerificationResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'verified',
    'predecessorOperationId',
    'successorOperationId',
    'contextRevision',
    'operationExpiresAt',
    'enrollmentExpiresAt',
    'enrollmentSlot',
  ]);

  const predecessorOperationId = abandonmentOperationId(
    record['predecessorOperationId'],
  );

  const successorOperationId = abandonmentOperationId(
    record['successorOperationId'],
  );

  const contextRevision = coordinatedRevision(
    record['contextRevision'],
  );

  const operationExpiresAt = isoTimestamp(
    record['operationExpiresAt'],
  );

  const enrollmentExpiresAt = isoTimestamp(
    record['enrollmentExpiresAt'],
  );

  const enrollmentSlot = coordinatedSlot(
    record['enrollmentSlot'],
  );

  if (
    record['verified'] !== true ||
    predecessorOperationId === successorOperationId ||
    contextRevision === '0' ||
    Date.parse(enrollmentExpiresAt) >
      Date.parse(operationExpiresAt)
  ) {
    return invalid();
  }

  return Object.freeze({
    verified: true as const,
    predecessorOperationId,
    successorOperationId,
    contextRevision,
    operationExpiresAt,
    enrollmentExpiresAt,
    enrollmentSlot,
  });
}


export function parseCoordinatedSessionReconciliationResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    'operationId',
    'userId',
    'sessionId',
    'contextRevision',
    'contextExpiresAt',
    'sessionCreatedAt',
    'sessionExpiresAt',
    'refreshCookieSlot',
    'refreshGeneration',
  ]);

  const operationId = abandonmentOperationId(
    record['operationId'],
  );

  const contextRevision = coordinatedRevision(
    record['contextRevision'],
  );

  const contextExpiresAt = isoTimestamp(
    record['contextExpiresAt'],
  );

  const sessionCreatedAt = isoTimestamp(
    record['sessionCreatedAt'],
  );

  const sessionExpiresAt = isoTimestamp(
    record['sessionExpiresAt'],
  );

  const refreshCookieSlot = coordinatedSlot(
    record['refreshCookieSlot'],
  );

  const refreshGeneration = coordinatedRevision(
    record['refreshGeneration'],
  );

  if (
    BigInt(contextRevision) < 2n ||
    contextExpiresAt !== sessionExpiresAt ||
    Date.parse(sessionExpiresAt) -
      Date.parse(sessionCreatedAt) !==
        30 * 24 * 60 * 60 * 1000
  ) {
    return invalid();
  }

  return Object.freeze({
    operationId,
    userId: abandonmentOperationId(record['userId']),
    sessionId: abandonmentOperationId(record['sessionId']),
    contextRevision,
    contextExpiresAt,
    sessionCreatedAt,
    sessionExpiresAt,
    refreshCookieSlot,
    refreshGeneration,
  });
}

export function parseCoordinatedRestorationRecoveryResponse(
  value: unknown,
) {
  const record = exactRecord(value, [
    ...ACCESS_KEYS,
    'operationId',
    'sessionId',
    'contextRevision',
    'contextExpiresAt',
    'sessionCreatedAt',
    'sessionExpiresAt',
    'refreshCookieSlot',
    'refreshGeneration',
  ]);

  const metadata = parseCoordinatedSessionReconciliationResponse({
    operationId: record['operationId'],
    userId: record['userId'],
    sessionId: record['sessionId'],
    contextRevision: record['contextRevision'],
    contextExpiresAt: record['contextExpiresAt'],
    sessionCreatedAt: record['sessionCreatedAt'],
    sessionExpiresAt: record['sessionExpiresAt'],
    refreshCookieSlot: record['refreshCookieSlot'],
    refreshGeneration: record['refreshGeneration'],
  });

  if (
    metadata.refreshGeneration !== '1' ||
    BigInt(metadata.contextRevision) < 3n
  ) {
    return invalid();
  }

  return Object.freeze({
    ...readAccessCredentials(record),
    ...metadata,
  });
}

/**
 * Durable SESSION_LOGOUT preparation has a dedicated
 * HTTP contract and must not broaden generic operation kinds.
 */
export function parseCoordinatedLogoutPreparationResponse(
  value: unknown,
  expectedRequestId: string,
  expectedContextSlot: string,
) {
  const record = exactRecord(value, [
    'requestId',
    'operationId',
    'kind',
    'operationSlot',
    'expiresAt',
  ]);

  const requestId = abandonmentOperationId(
    record['requestId'],
  );
  const operationId = abandonmentOperationId(
    record['operationId'],
  );
  const operationSlot = coordinatedSlot(
    record['operationSlot'],
  );

  if (
    requestId !== expectedRequestId ||
    operationId === requestId ||
    record['kind'] !== 'SESSION_LOGOUT' ||
    operationSlot === coordinatedSlot(expectedContextSlot)
  ) {
    return invalid();
  }

  return Object.freeze({
    requestId,
    operationId,
    kind: 'SESSION_LOGOUT' as const,
    operationSlot,
    expiresAt: isoTimestamp(record['expiresAt']),
  });
}

function positiveLogoutRevision(value: unknown): string {
  const result = coordinatedRevision(value);

  if (result === '0') {
    return invalid();
  }

  return result;
}

function boundLogoutOperationId(
  value: unknown,
  expectedOperationId: string,
): string {
  const result = abandonmentOperationId(value);

  if (result !== abandonmentOperationId(expectedOperationId)) {
    return invalid();
  }

  return result;
}

export function parseCoordinatedLogoutExecutionResponse(
  value: unknown,
  expectedOperationId: string,
  expectedOriginalRevision: string,
) {
  const record = exactRecord(value, [
    'operationId',
    'contextRevision',
  ]);

  const operationId = boundLogoutOperationId(
    record['operationId'],
    expectedOperationId,
  );

  const contextRevision = positiveLogoutRevision(
    record['contextRevision'],
  );

  const original = positiveLogoutRevision(
    expectedOriginalRevision,
  );

  if (BigInt(contextRevision) !== BigInt(original) + 1n) {
    return invalid();
  }

  return Object.freeze({
    operationId,
    contextRevision,
  });
}

export function parseCoordinatedLogoutStatusResponse(
  value: unknown,
  expectedOperationId: string,
  expectedOriginalRevision: string,
) {
  const record = exactRecord(value, [
    'operationId',
    'outcome',
    'originalRevision',
    'contextRevision',
  ]);

  const operationId = boundLogoutOperationId(
    record['operationId'],
    expectedOperationId,
  );

  const originalRevision = positiveLogoutRevision(
    record['originalRevision'],
  );

  const contextRevision = positiveLogoutRevision(
    record['contextRevision'],
  );

  const outcome = record['outcome'];

  if (
    originalRevision !== positiveLogoutRevision(
      expectedOriginalRevision,
    ) ||
    (
      outcome !== 'PENDING' &&
      outcome !== 'LOGOUT_COMMITTED'
    )
  ) {
    return invalid();
  }

  const advance = outcome === 'PENDING' ? 0n : 1n;

  if (
    BigInt(contextRevision) !==
      BigInt(originalRevision) + advance
  ) {
    return invalid();
  }

  return Object.freeze({
    operationId,
    outcome,
    originalRevision,
    contextRevision,
  });
}

export function parseCoordinatedLogoutAcknowledgementResponse(
  value: unknown,
  expectedOperationId: string,
  expectedOriginalRevision: string,
) {
  const record = exactRecord(value, [
    'operationId',
    'outcome',
    'originalRevision',
    'contextRevision',
    'acknowledgedAt',
  ]);

  const operationId = boundLogoutOperationId(
    record['operationId'],
    expectedOperationId,
  );

  const originalRevision = positiveLogoutRevision(
    record['originalRevision'],
  );

  const contextRevision = positiveLogoutRevision(
    record['contextRevision'],
  );

  if (
    record['outcome'] !== 'LOGOUT_ACKNOWLEDGED' ||
    originalRevision !== positiveLogoutRevision(
      expectedOriginalRevision,
    ) ||
    BigInt(contextRevision) !== BigInt(originalRevision) + 1n
  ) {
    return invalid();
  }

  return Object.freeze({
    operationId,
    outcome: 'LOGOUT_ACKNOWLEDGED' as const,
    originalRevision,
    contextRevision,
    acknowledgedAt: isoTimestamp(record['acknowledgedAt']),
  });
}

/**
 * Transport shape only. The calling workflow must own
 * the exact session and independently verify the returned
 * revision before mutating local session state.
 */
export function parseCoordinatedRevocationReconciliationResponse(
  value: unknown,
) {
  const record = exactRecord(value, ['contextRevision']);

  return Object.freeze({
    contextRevision: positiveLogoutRevision(
      record['contextRevision'],
    ),
  });
}
