import {
  parseCoordinatedSessionReconciliationResponse,
  parseCoordinatedRestorationRecoveryResponse,
  AuthResponseValidationError as ReconciliationResponseError,
} from '../models/auth-response.validation';

import {
  HttpClient,
  HttpContext,
  HttpHeaders,
} from '@angular/common/http';

import {
  inject,
  Injectable,
} from '@angular/core';

import { map, type Observable } from 'rxjs';

import {
  AUTH_API_BASE_URL,
  buildAuthApiUrl,
  normalizeAuthApiBaseUrl,
} from '../config/auth-api.config';

import { AUTH_REQUIRED } from '../http/auth-request.context';

import { AuthRequestValidationError } from './auth-api.service';

import {
  parseCoordinatedContextResponse,
  parseCoordinatedGoogleChallengeResponse,
  parseCoordinatedGoogleChallengeAcknowledgementResponse,
  parseCoordinatedGoogleAuthenticationResponse,
  parseCoordinatedGoogleSuccessorVerificationResponse,
  parseCoordinatedOperationResponse,
  parseCoordinatedConfirmationResponse,
  parseCoordinatedSessionResponse,
  parseAuthoritativeCoordinatedStatusResponse,
  parseCoordinatedFailureResponse,
  parseCoordinatedRecoveryResponse,
  parseCoordinatedAcknowledgementResponse,
  type CoordinatedOperationKind,
} from '../models/auth-response.validation';

import {
  parseCoordinatedAbandonmentStatusResponse,
  parseCoordinatedAbandonmentResponse,
  parseDurablePreparationResponse,
  parseCoordinatedLogoutPreparationResponse,
  parseCoordinatedLogoutExecutionResponse,
  parseCoordinatedLogoutStatusResponse,
  parseCoordinatedLogoutAcknowledgementResponse,
  parseCoordinatedRevocationReconciliationResponse,
  parseCoordinatedPreparationStatusResponse,
  parseCoordinatedPreparationCancellationResponse,
} from '../models/auth-response.validation';

export interface CoordinatedContextReference {
  readonly contextSlot: string;
  readonly contextRevision: string;
}

export interface CoordinatedOperationReference
  extends CoordinatedContextReference {
  readonly operationSlot: string;
}

export interface CoordinatedGoogleSuccessorEvidence {
  readonly predecessorOperationId: string;
  readonly successorOperationId: string;
  readonly operationExpiresAt: string;
  readonly enrollmentExpiresAt: string;
  readonly enrollmentSlot: string;
}

type PrepareKind = Exclude<
  CoordinatedOperationKind,
  'GOOGLE_ENROLLMENT'
>;

type RecoveryKind = Exclude<
  CoordinatedOperationKind,
  'GOOGLE_CHALLENGE'
>;

const PREPARE_KINDS = [
  'EMAIL_LOGIN',
  'GOOGLE_CHALLENGE',
  'GOOGLE_LOGIN',
  'SESSION_REFRESH',
  'SESSION_RESTORE',
] as const;

const ALL_KINDS = [
  ...PREPARE_KINDS,
  'GOOGLE_ENROLLMENT',
] as const;

const RECOVERY_KINDS = [
  'EMAIL_LOGIN',
  'GOOGLE_LOGIN',
  'GOOGLE_ENROLLMENT',
  'SESSION_REFRESH',
  'SESSION_RESTORE',
] as const;

function invalid(): never {
  throw new AuthRequestValidationError();
}

function slot(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 64 ||
    /[^0-9a-f]/.test(value)
  ) {
    return invalid();
  }

  return value;
}

function revision(value: unknown): string {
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

function kind<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T {
  for (const candidate of allowed) {
    if (candidate === value) {
      return candidate;
    }
  }

  return invalid();
}

function contextFields(
  input: CoordinatedContextReference,
) {
  return {
    contextSlot: slot(input?.contextSlot),
    contextRevision: revision(input?.contextRevision),
  };
}

function operationFields(
  input: CoordinatedOperationReference,
) {
  const context = contextFields(input);
  const operationSlot = slot(input?.operationSlot);

  if (operationSlot === context.contextSlot) {
    return invalid();
  }

  return { ...context, operationSlot };
}

function refreshFields(
  input: CoordinatedOperationReference,
  refreshSlot: string,
) {
  const operation = operationFields(input);
  const validatedSlot = slot(refreshSlot);

  if (
    validatedSlot === operation.contextSlot ||
    validatedSlot === operation.operationSlot
  ) {
    return invalid();
  }

  return {
    ...operation,
    refreshSlot: validatedSlot,
  };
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

function googleFields(
  input: CoordinatedOperationReference,
  additionalSlot: string,
) {
  const operation = operationFields(input);
  const validatedSlot = slot(additionalSlot);

  if (
    validatedSlot === operation.contextSlot ||
    validatedSlot === operation.operationSlot
  ) {
    return invalid();
  }

  return { operation, validatedSlot };
}

function preparationFields(
  context: CoordinatedContextReference,
  operationKind: PrepareKind,
  requestId: string,
) {
  const fields = contextFields(context);

  if (
    fields.contextRevision === '0' ||
    typeof requestId !== 'string' ||
    requestId.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)
  ) {
    return invalid();
  }

  return {
    ...fields,
    kind: kind(operationKind, PREPARE_KINDS),
    requestId,
  };
}


function logoutIdentifier(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  ) {
    return invalid();
  }

  return value;
}

function logoutPreparationFields(
  context: CoordinatedContextReference,
  requestId: string,
) {
  const fields = contextFields(context);

  if (fields.contextRevision === '0') {
    return invalid();
  }

  return {
    ...fields,
    requestId: logoutIdentifier(requestId),
  };
}

function logoutOperationFields(
  operation: CoordinatedOperationReference,
) {
  const fields = operationFields(operation);

  if (fields.contextRevision === '0') {
    return invalid();
  }

  return fields;
}

function logoutSignedEvidence(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 4096 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$(?![\s\S])/.test(value)
  ) {
    return invalid();
  }

  return value;
}


export interface CoordinatedSessionInspection {
  readonly status:
    | 'ACTIVE'
    | 'REVOKED'
    | 'REVOKED_RECONCILIATION_REQUIRED';
  readonly userId: string;
  readonly sessionId: string;
  readonly contextRevision: string;
}

export function parseSessionInspectionResponse(
  value: unknown,
  expectedUserId: string,
  expectedSessionId: string,
  expectedRevision: string,
): CoordinatedSessionInspection {
  const reject = (): never => {
    throw new ReconciliationResponseError();
  };

  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(
      Object.getPrototypeOf(value),
    )
  ) {
    return reject();
  }

  const fields = [
    'status',
    'userId',
    'sessionId',
    'contextRevision',
  ];

  const keys = Reflect.ownKeys(value);

  if (
    keys.length !== fields.length ||
    keys.some(
      key =>
        typeof key !== 'string' ||
        !fields.includes(key),
    )
  ) {
    return reject();
  }

  const read = (field: string): unknown => {
    const descriptor =
      Object.getOwnPropertyDescriptor(value, field);

    if (
      !descriptor ||
      !descriptor.enumerable ||
      !Object.prototype.hasOwnProperty.call(
        descriptor,
        'value',
      )
    ) {
      return reject();
    }

    return descriptor.value;
  };

  const status = read('status');
  const userId = read('userId');
  const sessionId = read('sessionId');
  const contextRevision = read('contextRevision');

  if (
    (
      status !== 'ACTIVE' &&
      status !== 'REVOKED' &&
      status !== 'REVOKED_RECONCILIATION_REQUIRED'
    ) ||
    userId !== expectedUserId ||
    sessionId !== expectedSessionId ||
    contextRevision !== expectedRevision ||
    expectedRevision === '0'
  ) {
    return reject();
  }

  try {
    logoutIdentifier(userId);
    logoutIdentifier(sessionId);
    revision(contextRevision);
  } catch {
    return reject();
  }

  return Object.freeze({
    status,
    userId: expectedUserId,
    sessionId: expectedSessionId,
    contextRevision: expectedRevision,
  });
}

const COORDINATED_ROUTES = Object.freeze({
  'operation/preparation-prepare': 'coordinatedPreparationPrepare',
  'operation/preparation-status': 'coordinatedPreparationStatus',
  'operation/preparation-cancel': 'coordinatedPreparationCancel',
  'logout/prepare': 'coordinatedLogoutPrepare',
  'logout/confirm': 'coordinatedLogoutConfirm',
  'logout/preparation-status': 'coordinatedLogoutPreparationStatus',
  'logout/cancel-preparation': 'coordinatedLogoutCancelPreparation',
  'logout/execute': 'coordinatedLogoutExecute',
  'logout/recover-reloaded': 'coordinatedLogoutRecoverReloaded',
  'logout/resolve-expired': 'coordinatedLogoutResolveExpired',
  'logout/status': 'coordinatedLogoutStatus',
  'logout/acknowledge': 'coordinatedLogoutAcknowledge',
  'revocation/reconcile': 'coordinatedRevocationReconcile',
  'revocation/reconcile-expired': 'coordinatedRevocationReconcileExpired',
  'context/prepare': 'coordinatedContextPrepare',
  'context/confirm': 'coordinatedContextConfirm',
  'operation/prepare': 'coordinatedOperationPrepare',
  'operation/confirm': 'coordinatedOperationConfirm',
  'operation/status': 'coordinatedOperationStatus',
  'operation/finalize-failure': 'coordinatedOperationFinalizeFailure',
  'operation/abandonment-status': 'coordinatedAbandonmentStatus',
  'operation/abandon': 'coordinatedOperationAbandon',
  'login': 'coordinatedLogin',
  'session/refresh': 'coordinatedSessionRefresh',
  'session/restore': 'coordinatedSessionRestore',
  'session/restore-acknowledged-login': 'coordinatedAcknowledgedLoginRestore',
  'session/recover-restoration': 'coordinatedRestorationRecovery',
  'session/recover': 'coordinatedSessionRecover',
  'session/acknowledge': 'coordinatedSessionAcknowledge',
  'session/reconcile': 'coordinatedSessionReconcile',
  'session/inspect': 'coordinatedSessionInspect',
  'session/inspect-expired': 'coordinatedSessionInspectExpired',
  'google/challenge/issue': 'coordinatedGoogleChallengeIssue',
  'google/challenge/acknowledge': 'coordinatedGoogleChallengeAcknowledge',
  'google/login': 'coordinatedGoogleLogin',
  'google/enrollment': 'coordinatedGoogleEnrollment',
  'google/enrollment/continue': 'coordinatedGoogleEnrollmentContinue',
  'google/enrollment/verify-successor': 'coordinatedGoogleSuccessorVerification',
} as const);

type CoordinatedRoute = keyof typeof COORDINATED_ROUTES;

@Injectable({ providedIn: 'root' })
export class CoordinatedAuthApiService {
  private readonly http = inject(HttpClient);

  private readonly baseUrl =
    normalizeAuthApiBaseUrl(inject(AUTH_API_BASE_URL));

  private post<T>(
    route: CoordinatedRoute,
    body: object,
    parser: (value: unknown) => T,
    signedIdentity?: string,
  ): Observable<T> {
    return this.http.post<unknown>(
      buildAuthApiUrl(this.baseUrl, COORDINATED_ROUTES[route]),
      body,
      {
        headers: new HttpHeaders({
          'Content-Type': 'application/json',
          ...(signedIdentity === undefined
            ? {}
            : { Authorization: `Bearer ${signedIdentity}` }),
        }),
        context: new HttpContext().set(AUTH_REQUIRED, false),
        withCredentials: true,
        credentials: 'include',
        redirect: 'error',
      },
    ).pipe(map(parser));
  }




  /**
   * Read-only exact-session inspection.
   *
   * No refresh, restoration, logout, acknowledgement,
   * credential adoption or automatic mutation replay.
   * The caller must independently verify lifecycle,
   * runtime revision and recovery restrictions.
   */
  inspectSession(
    context: CoordinatedContextReference,
    accessEvidence: string,
    expectedUserId: string,
    expectedSessionId: string,
  ): Observable<CoordinatedSessionInspection> {
    const fields = contextFields(context);
    const userId = logoutIdentifier(expectedUserId);
    const sessionId = logoutIdentifier(expectedSessionId);
    const evidence = logoutSignedEvidence(accessEvidence);

    if (fields.contextRevision === '0') {
      return invalid();
    }

    return this.post(
      'session/inspect',
      fields,
      value => parseSessionInspectionResponse(
        value,
        userId,
        sessionId,
        fields.contextRevision,
      ),
      evidence,
    );
  }

  /**
   * Restricted read-only inspection exclusively for
   * already-revoked sessions with expired access evidence.
   *
   * Never substitutes for ordinary session validation.
   */
  inspectExpiredSession(
    context: CoordinatedContextReference,
    refreshSlot: string,
    accessEvidence: string,
    expectedUserId: string,
    expectedSessionId: string,
  ): Observable<CoordinatedSessionInspection> {
    const fields = contextFields(context);
    const validatedSlot = slot(refreshSlot);
    const userId = logoutIdentifier(expectedUserId);
    const sessionId = logoutIdentifier(expectedSessionId);
    const evidence = logoutSignedEvidence(accessEvidence);

    if (
      fields.contextRevision === '0' ||
      validatedSlot === fields.contextSlot
    ) {
      return invalid();
    }

    return this.post(
      'session/inspect-expired',
      { ...fields, refreshSlot: validatedSlot },
      value => {
        const result = parseSessionInspectionResponse(
          value,
          userId,
          sessionId,
          fields.contextRevision,
        );

        if (result.status !== 'REVOKED_RECONCILIATION_REQUIRED') {
          throw new ReconciliationResponseError();
        }

        return result;
      },
      evidence,
    );
  }

  executeLogout(
    operation: CoordinatedOperationReference,
    refreshSlot: string,
    accessEvidence: string,
    expectedOperationId: string,
  ) {
    const fields = refreshFields(operation, refreshSlot);
    const expected = logoutIdentifier(expectedOperationId);
    const evidence = logoutSignedEvidence(accessEvidence);

    if (fields.contextRevision === '0') {
      return invalid();
    }

    return this.post(
      'logout/execute',
      fields,
      value => parseCoordinatedLogoutExecutionResponse(
        value,
        expected,
        fields.contextRevision,
      ),
      evidence,
    );
  }


  /**
   * Restricted recovery of an already-revoked logout
   * operation after loss of in-memory access evidence.
   *
   * Cookie proof only. No access credential issuance.
   * The caller must independently verify exact recovery
   * metadata, generation and browser coordination locks.
   */
  recoverReloadedLogout(
    operation: CoordinatedOperationReference,
    refreshSlot: string,
    expectedOperationId: string,
  ) {
    const fields = refreshFields(operation, refreshSlot);
    const expected = logoutIdentifier(expectedOperationId);

    if (fields.contextRevision === '0') {
      return invalid();
    }

    return this.post(
      'logout/recover-reloaded',
      { ...fields, operationId: expected },
      value => parseCoordinatedLogoutExecutionResponse(
        value,
        expected,
        fields.contextRevision,
      ),
    );
  }


  /**
   * Restricted resolution of an exact expired logout operation.
   *
   * Uses browser context and retained refresh cookie proof only.
   * An expired operation cookie or bearer credential is not
   * submitted by this transport as authorization evidence.
   *
   * This receipt confirms resolution, not normal acknowledgement
   * and not successful authentication.
   */
  resolveExpiredLogout(
    operation: CoordinatedOperationReference,
    refreshSlot: string,
    expectedOperationId: string,
  ) {
    const fields = refreshFields(operation, refreshSlot);
    const expected = logoutIdentifier(expectedOperationId);

    if (fields.contextRevision === '0') {
      return invalid();
    }

    return this.post(
      'logout/resolve-expired',
      { ...fields, operationId: expected },
      value => {
        const receipt = parseCoordinatedLogoutExecutionResponse(
          value,
          expected,
          fields.contextRevision,
        );

        if (
          typeof value !== 'object' ||
          value === null ||
          Array.isArray(value) ||
          Object.keys(value).length !== 2 ||
          !Object.prototype.hasOwnProperty.call(
            value, 'operationId',
          ) ||
          !Object.prototype.hasOwnProperty.call(
            value, 'contextRevision',
          ) ||
          BigInt(receipt.contextRevision) !==
            BigInt(fields.contextRevision) + 1n
        ) {
          return invalid();
        }

        return receipt;
      },
    );
  }

  logoutStatus(
    originalOperation: CoordinatedOperationReference,
    expectedOperationId: string,
  ) {
    const fields = logoutOperationFields(originalOperation);
    const expected = logoutIdentifier(expectedOperationId);

    return this.post(
      'logout/status',
      fields,
      value => parseCoordinatedLogoutStatusResponse(
        value,
        expected,
        fields.contextRevision,
      ),
    );
  }

  acknowledgeLogout(
    originalOperation: CoordinatedOperationReference,
    expectedOperationId: string,
  ) {
    const fields = logoutOperationFields(originalOperation);
    const expected = logoutIdentifier(expectedOperationId);

    return this.post(
      'logout/acknowledge',
      fields,
      value => parseCoordinatedLogoutAcknowledgementResponse(
        value,
        expected,
        fields.contextRevision,
      ),
    );
  }

  reconcileRevokedSession(
    context: CoordinatedContextReference,
    accessEvidence: string,
  ) {
    const fields = contextFields(context);
    const evidence = logoutSignedEvidence(accessEvidence);

    if (fields.contextRevision === '0') {
      return invalid();
    }

    return this.post(
      'revocation/reconcile',
      fields,
      parseCoordinatedRevocationReconciliationResponse,
      evidence,
    );
  }

  /**
   * Restricted reconciliation of the exact already-revoked
   * authoritative session. The caller must retain lifecycle,
   * revision, metadata and recovery-owner fencing.
   */
  reconcileExpiredRevokedSession(
    context: CoordinatedContextReference,
    refreshSlot: string,
    accessEvidence: string,
  ) {
    const fields = contextFields(context);
    const validatedSlot = slot(refreshSlot);
    const evidence = logoutSignedEvidence(accessEvidence);

    if (
      fields.contextRevision === '0' ||
      validatedSlot === fields.contextSlot
    ) {
      return invalid();
    }

    return this.post(
      'revocation/reconcile-expired',
      { ...fields, refreshSlot: validatedSlot },
      parseCoordinatedRevocationReconciliationResponse,
      evidence,
    );
  }

  prepareLogout(
    context: CoordinatedContextReference,
    requestId: string,
  ) {
    const fields = logoutPreparationFields(context, requestId);

    return this.post(
      'logout/prepare',
      fields,
      value => parseCoordinatedLogoutPreparationResponse(
        value,
        fields.requestId,
        fields.contextSlot,
      ),
    );
  }

  confirmLogout(
    operation: CoordinatedOperationReference,
    expectedOperationId: string,
  ) {
    const fields = logoutOperationFields(operation);
    const expected = logoutIdentifier(expectedOperationId);

    return this.post(
      'logout/confirm',
      fields,
      value => {
        const result = parseCoordinatedConfirmationResponse(value);

        if (result.operationId !== expected) {
          throw new ReconciliationResponseError();
        }

        return result;
      },
    );
  }

  logoutPreparationStatus(
    context: CoordinatedContextReference,
    requestId: string,
  ) {
    const fields = logoutPreparationFields(context, requestId);

    return this.post(
      'logout/preparation-status',
      fields,
      value => {
        const result = parseCoordinatedPreparationStatusResponse(
          value,
          fields.requestId,
        );

        if (
          result.outcome === 'ABANDONABLE' &&
          result.operationId === fields.requestId
        ) {
          throw new ReconciliationResponseError();
        }

        return result;
      },
    );
  }

  cancelLogoutPreparation(
    context: CoordinatedContextReference,
    requestId: string,
  ) {
    const fields = logoutPreparationFields(context, requestId);

    return this.post(
      'logout/cancel-preparation',
      fields,
      value => parseCoordinatedPreparationCancellationResponse(
        value,
        fields.requestId,
      ),
    );
  }

  prepareDurableOperation(
    context: CoordinatedContextReference,
    operationKind: PrepareKind,
    requestId: string,
  ) {
    const fields = preparationFields(
      context, operationKind, requestId,
    );

    return this.post(
      'operation/preparation-prepare',
      fields,
      value => {
        const result = parseDurablePreparationResponse(
          value,
          fields.requestId,
          fields.kind,
        );

        if (result.operationSlot === fields.contextSlot) {
          return invalid();
        }

        return result;
      },
    );
  }

  preparationStatus(
    context: CoordinatedContextReference,
    operationKind: PrepareKind,
    requestId: string,
  ) {
    const fields = preparationFields(
      context, operationKind, requestId,
    );

    return this.post(
      'operation/preparation-status',
      fields,
      value => parseCoordinatedPreparationStatusResponse(
        value, fields.requestId,
      ),
    );
  }

  cancelPreparationRequest(
    context: CoordinatedContextReference,
    operationKind: PrepareKind,
    requestId: string,
  ) {
    const fields = preparationFields(
      context, operationKind, requestId,
    );

    return this.post(
      'operation/preparation-cancel',
      fields,
      value => parseCoordinatedPreparationCancellationResponse(
        value, fields.requestId,
      ),
    );
  }

  abandonmentStatus(
    context: CoordinatedContextReference,
  ) {
    return this.post(
      'operation/abandonment-status',
      contextFields(context),
      parseCoordinatedAbandonmentStatusResponse,
    );
  }

  abandonPreparation(
    context: CoordinatedContextReference,
    operationId: string,
  ) {
    if (
      typeof operationId !== 'string' ||
      operationId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)
    ) {
      return invalid();
    }

    return this.post(
      'operation/abandon',
      {
        ...contextFields(context),
        operationId,
      },
      value => parseCoordinatedAbandonmentResponse(
        value,
        operationId,
      ),
    );
  }

  prepareContext() {
    return this.post(
      'context/prepare',
      {},
      parseCoordinatedContextResponse,
    );
  }

  confirmContext(contextSlot: string) {
    return this.post(
      'context/confirm',
      { contextSlot: slot(contextSlot) },
      parseCoordinatedContextResponse,
    );
  }

  prepareOperation(
    context: CoordinatedContextReference,
    operationKind: PrepareKind,
  ) {
    return this.post(
      'operation/prepare',
      {
        ...contextFields(context),
        kind: kind(operationKind, PREPARE_KINDS),
      },
      parseCoordinatedOperationResponse,
    );
  }

  confirmOperation(
    operation: CoordinatedOperationReference,
    operationKind: CoordinatedOperationKind,
  ) {
    return this.post(
      'operation/confirm',
      {
        ...operationFields(operation),
        kind: kind(operationKind, ALL_KINDS),
      },
      parseCoordinatedConfirmationResponse,
    );
  }

  status(
    operation: CoordinatedOperationReference,
    operationKind: CoordinatedOperationKind,
  ) {
    const fields = operationFields(operation);
    const requestedKind = kind(operationKind, ALL_KINDS);

    return this.post(
      'operation/status',
      {
        ...fields,
        kind: requestedKind,
      },
      value => {
        const response =
          parseAuthoritativeCoordinatedStatusResponse(value);

        if (response.outcome === 'FAILED') {
          if (
            requestedKind !== 'EMAIL_LOGIN' ||
            response.originalRevision !== fields.contextRevision ||
            response.contextRevision !== fields.contextRevision
          ) {
            throw new ReconciliationResponseError();
          }
        }

        return response;
      },
    );
  }

  finalizeEmailLoginFailure(
    operation: CoordinatedOperationReference,
  ) {
    const fields = operationFields(operation);

    if (BigInt(fields.contextRevision) < 1n) {
      return invalid();
    }

    return this.post(
      'operation/finalize-failure',
      {
        ...fields,
        kind: 'EMAIL_LOGIN' as const,
      },
      value => parseCoordinatedFailureResponse(
        value,
        fields.contextRevision,
      ),
    );
  }

  login(
    operation: CoordinatedOperationReference,
    identifier: string,
    password: string,
  ) {
    if (
      typeof identifier !== 'string' ||
      identifier.length === 0 ||
      typeof password !== 'string' ||
      password.length === 0
    ) {
      return invalid();
    }

    return this.post(
      'login',
      {
        ...operationFields(operation),
        identifier,
        password,
      },
      parseCoordinatedSessionResponse,
    );
  }

  refresh(
    operation: CoordinatedOperationReference,
    refreshSlot: string,
    signedEvidence: string,
  ) {
    if (
      typeof signedEvidence !== 'string' ||
      signedEvidence.length > 4096 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$(?![\s\S])/
        .test(signedEvidence)
    ) {
      return invalid();
    }

    return this.post(
      'session/refresh',
      {
        ...refreshFields(operation, refreshSlot),
        signedEvidence,
      },
      parseCoordinatedSessionResponse,
    );
  }

  recoverRestorationSuccessor(
    operation: CoordinatedOperationReference,
    originalRevision: string,
    successorOperationId: string,
    predecessor: Readonly<{
      operationId: string;
      userId: string;
      sessionId: string;
    }>,
  ) {
    const fields = operationFields(operation);
    const original = revision(originalRevision);

    const identity = Object.freeze({
      operationId: predecessor?.operationId,
      userId: predecessor?.userId,
      sessionId: predecessor?.sessionId,
    });

    const validId = (value: unknown): value is string =>
      typeof value === 'string' &&
      value.length === 36 &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        .test(value);

    if (
      !validId(identity.operationId) ||
      !validId(identity.userId) ||
      !validId(identity.sessionId) ||
      !validId(successorOperationId) ||
      successorOperationId === identity.operationId ||
      BigInt(original) < 1n ||
      BigInt(fields.contextRevision) !== BigInt(original) + 2n
    ) {
      return invalid();
    }

    return this.post(
      'session/recover-restoration',
      {
        ...fields,
        originalRevision: original,
        predecessorOperationId: identity.operationId,
        userId: identity.userId,
        sessionId: identity.sessionId,
      },
      value => {
        const result =
          parseCoordinatedRestorationRecoveryResponse(value);

        if (
          result.operationId !== successorOperationId ||
          result.userId !== identity.userId ||
          result.sessionId !== identity.sessionId ||
          result.contextRevision !== fields.contextRevision ||
          result.refreshCookieSlot === fields.contextSlot ||
          result.refreshCookieSlot === fields.operationSlot
        ) {
          throw new ReconciliationResponseError();
        }

        return result;
      },
    );
  }

  restoreAcknowledgedLogin(
    operation: CoordinatedOperationReference,
    refreshSlot: string,
    predecessor: Readonly<{
      operationId: string;
      userId: string;
      sessionId: string;
    }>,
  ) {
    if (
      predecessor === null ||
      typeof predecessor !== 'object'
    ) {
      return invalid();
    }

    const identity = Object.freeze({
      operationId: predecessor.operationId,
      userId: predecessor.userId,
      sessionId: predecessor.sessionId,
    });

    const validId = (value: unknown): value is string =>
      typeof value === 'string' &&
      value.length === 36 &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        .test(value);

    if (
      !validId(identity.operationId) ||
      !validId(identity.userId) ||
      !validId(identity.sessionId)
    ) {
      return invalid();
    }

    const fields = refreshFields(
      operation,
      refreshSlot,
    );

    if (BigInt(fields.contextRevision) < 2n) {
      return invalid();
    }

    return this.post(
      'session/restore-acknowledged-login',
      {
        ...fields,
        predecessorOperationId: identity.operationId,
        userId: identity.userId,
        sessionId: identity.sessionId,
      },
      value => {
        const session =
          parseCoordinatedSessionResponse(value);

        if (
          session.userId !== identity.userId ||
          session.sessionId !== identity.sessionId
        ) {
          return invalid();
        }

        return session;
      },
    );
  }

  restore(
    operation: CoordinatedOperationReference,
    refreshSlot: string,
  ) {
    return this.post(
      'session/restore',
      refreshFields(operation, refreshSlot),
      parseCoordinatedSessionResponse,
    );
  }

  recover(
    operation: CoordinatedOperationReference,
    operationKind: RecoveryKind,
  ) {
    return this.post(
      'session/recover',
      {
        ...operationFields(operation),
        kind: kind(operationKind, RECOVERY_KINDS),
      },
      parseCoordinatedRecoveryResponse,
    );
  }

  acknowledge(
    operation: CoordinatedOperationReference,
    operationKind: RecoveryKind,
  ) {
    return this.post(
      'session/acknowledge',
      {
        ...operationFields(operation),
        kind: kind(operationKind, RECOVERY_KINDS),
      },
      parseCoordinatedAcknowledgementResponse,
    );
  }

  reconcileSession(
    operation: CoordinatedOperationReference,
    operationKind: RecoveryKind,
  ) {
    const fields = operationFields(operation);
    const validatedKind = kind(
      operationKind, RECOVERY_KINDS,
    );

    if (BigInt(fields.contextRevision) < 2n) {
      return invalid();
    }

    return this.post(
      'session/reconcile',
      {
        ...fields,
        kind: validatedKind,
      },
      value => {
        const result =
          parseCoordinatedSessionReconciliationResponse(value);

        const rotation =
          validatedKind === 'SESSION_REFRESH' ||
          validatedKind === 'SESSION_RESTORE';

        if (
          result.contextRevision !== fields.contextRevision ||
          result.refreshCookieSlot === fields.contextSlot ||
          result.refreshCookieSlot === fields.operationSlot ||
          (
            rotation
              ? BigInt(result.refreshGeneration) < 1n
              : result.refreshGeneration !== '0'
          )
        ) {
          throw new ReconciliationResponseError();
        }

        return result;
      },
    );
  }

  issueGoogleChallenge(
    operation: CoordinatedOperationReference,
  ) {
    return this.post(
      'google/challenge/issue',
      operationFields(operation),
      parseCoordinatedGoogleChallengeResponse,
    );
  }

  acknowledgeGoogleChallenge(
    operation: CoordinatedOperationReference,
    challengeSlot: string,
  ) {
    const fields = googleFields(operation, challengeSlot);

    return this.post(
      'google/challenge/acknowledge',
      {
        ...fields.operation,
        challengeSlot: fields.validatedSlot,
      },
      parseCoordinatedGoogleChallengeAcknowledgementResponse,
    );
  }

  googleLogin(
    operation: CoordinatedOperationReference,
    challengeSlot: string,
    nonce: string,
    credential: string,
  ) {
    const fields = googleFields(operation, challengeSlot);

    if (
      typeof credential !== 'string' ||
      credential.length === 0 ||
      credential.length > 8192 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$(?![\s\S])/
        .test(credential)
    ) {
      return invalid();
    }

    return this.post(
      'google/login',
      {
        ...fields.operation,
        challengeSlot: fields.validatedSlot,
        nonce: googleSecret(nonce),
        credential,
      },
      parseCoordinatedGoogleAuthenticationResponse,
    );
  }

  completeGoogleEnrollment(
    operation: CoordinatedOperationReference,
    enrollmentSlot: string,
    token: string,
    username: string,
    fullName: string | null,
  ) {
    const fields = googleFields(operation, enrollmentSlot);

    if (
      typeof username !== 'string' ||
      username.length === 0 ||
      (
        fullName !== null &&
        typeof fullName !== 'string'
      )
    ) {
      return invalid();
    }

    return this.post(
      'google/enrollment',
      {
        ...fields.operation,
        enrollmentSlot: fields.validatedSlot,
        token: googleSecret(token),
        username,
        fullName: fullName ?? '',
      },
      parseCoordinatedSessionResponse,
    );
  }

  verifyGoogleEnrollmentSuccessor(
    predecessor: CoordinatedOperationReference,
    successorSlot: string,
    evidence: CoordinatedGoogleSuccessorEvidence,
  ) {
    const fields = operationFields(predecessor);
    const validatedSuccessorSlot = slot(successorSlot);

    if (
      fields.contextRevision === '0' ||
      validatedSuccessorSlot === fields.contextSlot ||
      validatedSuccessorSlot === fields.operationSlot
    ) {
      return invalid();
    }

    const expected =
      parseCoordinatedGoogleSuccessorVerificationResponse({
        verified: true,
        predecessorOperationId: evidence?.predecessorOperationId,
        successorOperationId: evidence?.successorOperationId,
        contextRevision: fields.contextRevision,
        operationExpiresAt: evidence?.operationExpiresAt,
        enrollmentExpiresAt: evidence?.enrollmentExpiresAt,
        enrollmentSlot: evidence?.enrollmentSlot,
      });

    if (
      expected.enrollmentSlot === fields.contextSlot ||
      expected.enrollmentSlot === fields.operationSlot ||
      expected.enrollmentSlot === validatedSuccessorSlot
    ) {
      return invalid();
    }

    return this.post(
      'google/enrollment/verify-successor',
      {
        contextSlot: fields.contextSlot,
        contextRevision: fields.contextRevision,
        predecessorSlot: fields.operationSlot,
        successorSlot: validatedSuccessorSlot,
      },
      value => {
        const result =
          parseCoordinatedGoogleSuccessorVerificationResponse(value);

        if (
          result.predecessorOperationId !==
            expected.predecessorOperationId ||
          result.successorOperationId !==
            expected.successorOperationId ||
          result.contextRevision !== expected.contextRevision ||
          result.operationExpiresAt !== expected.operationExpiresAt ||
          result.enrollmentExpiresAt !== expected.enrollmentExpiresAt ||
          result.enrollmentSlot !== expected.enrollmentSlot
        ) {
          return invalid();
        }

        return result;
      },
    );
  }

  continueGoogleEnrollment(
    operation: CoordinatedOperationReference,
  ) {
    return this.post(
      'google/enrollment/continue',
      operationFields(operation),
      parseCoordinatedSessionResponse,
    );
  }
}
