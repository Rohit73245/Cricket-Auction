import {
  selectRestorationSuccessorCandidate,
} from './restoration-successor-recovery.policy';

import {
  acceptRecoveredRestorationMetadata,
} from './restoration-successor-transition.policy';

import { firstValueFrom } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';


import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

import {
  parseCoordinatedSessionResponse,
  parseCoordinatedGoogleAuthenticationResponse,
  parseCoordinatedGoogleSuccessorVerificationResponse,
} from '../models/auth-response.validation';

import type {
  BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  BrowserDurablePreparation,
} from './browser-durable-preparation';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  acceptCommittedSessionMetadata,
  acceptAcknowledgedSessionMetadata,
  acceptGoogleEnrollmentSuccessorMetadata,
  assertOperationConfirmation,
  operationReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

import {
  hasAuthoritativeStatusRevision,
} from './authoritative-operation-revision.policy';

/**
 * A narrowly scoped credential-rejection candidate.
 * This is not authoritative operation-completion evidence.
 */
export function isDefinitiveEmailLoginRejection(
  error: unknown,
): boolean {
  return (
    error instanceof HttpErrorResponse &&
    error.status === 401 &&
    typeof error.error === 'object' &&
    error.error !== null &&
    error.error.message === 'Invalid authentication credentials.'
  );
}

type SessionResponse =
  ReturnType<typeof parseCoordinatedSessionResponse>;

type SessionApi = Pick<
  CoordinatedAuthApiService,
  'login' | 'refresh' | 'restore' |
  'status' | 'acknowledge'
>;

export type BrowserSessionExecutionResult =
  | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
  | Readonly<{
      kind: 'EMAIL_LOGIN_RECOVERY_REQUIRED';
      operationId: string;
      contextRevision: string;
      credentialRejected?: true;
    }>
  | Readonly<{
      kind: 'SESSION_FINALIZED';
      session: SessionResponse;
      receivedAt: number;
      metadata: BrowserCoordinationMetadata;
    }>;

export type FinalizedSessionEvidence = Extract<
  BrowserSessionExecutionResult,
  { kind: 'SESSION_FINALIZED' }
>;

export type LockHeldSessionAdoption = (
  evidence: FinalizedSessionEvidence,
  isCurrent: () => boolean,
  onAdopted?: () => void,
) => Promise<boolean>;

export interface BrowserGoogleChallengeEvidence {
  readonly contextSlot: string;
  readonly contextRevision: string;
  readonly challengeSlot: string;
  readonly nonce: string;
  readonly expiresAt: string;
}

type GoogleExecutionApi = Pick<
  CoordinatedAuthApiService,
  'googleLogin' |
  'verifyGoogleEnrollmentSuccessor' |
  'confirmOperation'
>;

export type BrowserGoogleExecutionResult =
  | BrowserSessionExecutionResult
  | Readonly<{
      kind: 'ENROLLMENT_AVAILABLE';
      operationId: string;
      contextSlot: string;
      contextRevision: string;
      enrollmentSlot: string;
      enrollmentExpiresAt: string;
      token: string;
      fullName: string | null;
    }>;

export interface BrowserGoogleEnrollmentEvidence {
  readonly operationId: string;
  readonly contextSlot: string;
  readonly contextRevision: string;
  readonly enrollmentSlot: string;
  readonly enrollmentExpiresAt: string;
  readonly token: string;
  readonly fullName: string | null;
}

type EnrollmentExecutionApi = Pick<
  CoordinatedAuthApiService,
  'completeGoogleEnrollment' |
  'continueGoogleEnrollment'
>;

export type EmailLoginIdentityObserver = (
  identity: Readonly<{
    operationId: string;
    contextRevision: string;
  }>,
) => void;

type SessionRequest =
  | Readonly<{
      kind: 'EMAIL_LOGIN';
      identifier: string;
      password: string;
    }>
  | Readonly<{
      kind: 'SESSION_REFRESH';
      signedEvidence: string;
      expectedUserId: string;
      expectedSessionId: string;
    }>
  | Readonly<{
      kind: 'SESSION_RESTORE';
    }>;

export class BrowserSessionExecution {
  #enrollmentEvidence =
    new WeakSet<BrowserGoogleEnrollmentEvidence>();

  constructor(
    private readonly preparation: BrowserDurablePreparation,
    private readonly storage: BrowserCoordinationStorage,
    private readonly notification: Readonly<{
      publish(): boolean;
    }>,
    private readonly api: SessionApi,
    private readonly now: () => number = Date.now,
    private readonly adoptSession?: LockHeldSessionAdoption,
  ) {}

  login(
    identifier: string,
    password: string,
    adoption?: LockHeldSessionAdoption,
    eligibility?: () => boolean,
    observeIdentity?: EmailLoginIdentityObserver,
  ) {
    return this.execute({
      kind: 'EMAIL_LOGIN',
      identifier,
      password,
    }, adoption, eligibility, observeIdentity);
  }

  refresh(
    signedEvidence: string,
    expectedUserId: string,
    expectedSessionId: string,
    adoption?: LockHeldSessionAdoption,
    eligibility?: () => boolean,
  ) {
    return this.execute({
      kind: 'SESSION_REFRESH',
      signedEvidence,
      expectedUserId,
      expectedSessionId,
    }, adoption, eligibility);
  }

  restore(
    adoption?: LockHeldSessionAdoption,
    eligibility?: () => boolean,
  ) {
    return this.execute({
      kind: 'SESSION_RESTORE',
    }, adoption, eligibility);
  }

  restoreAcknowledgedLogin(
    expected: BrowserCoordinationMetadata,
    predecessor: Readonly<{
      operationId: string;
      userId: string;
      sessionId: string;
    }>,
    restorationApi: Pick<
      CoordinatedAuthApiService,
      'restoreAcknowledgedLogin'
    >,
    authorization: () => boolean,
    adoption: LockHeldSessionAdoption,
  ) {
    const denied = () => Promise.resolve(Object.freeze({
      kind: 'COMPLETED' as const,
      value: this.required(),
    }));

    try {
      const identity = Object.freeze({
        operationId: predecessor.operationId,
        userId: predecessor.userId,
        sessionId: predecessor.sessionId,
      });

      const validId = (value: unknown): boolean =>
        typeof value === 'string' &&
        value.length === 36 &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
          .test(value);

      if (
        !validId(identity.operationId) ||
        !validId(identity.userId) ||
        !validId(identity.sessionId) ||
        typeof authorization !== 'function' ||
        typeof adoption !== 'function' ||
        expected.operation !== null ||
        expected.preparation != null ||
        expected.refresh?.generation !== '0' ||
        BigInt(expected.context.revision) < 2n
      ) {
        return denied();
      }

      return this.preparation.prepareBoundRestoration(
        expected,
        () => this.eligible(authorization),
        async (
          original,
        ): Promise<BrowserSessionExecutionResult> => {
          try {
            if (
              original.operation?.kind !== 'SESSION_RESTORE' ||
              original.operation.id === identity.operationId ||
              original.refresh?.generation !== '0' ||
              !this.eligible(authorization) ||
              !this.matches(original)
            ) {
              return this.required();
            }

            const session = parseCoordinatedSessionResponse(
              await firstValueFrom(
                restorationApi.restoreAcknowledgedLogin(
                  operationReference(original),
                  original.refresh.slot,
                  identity,
                ),
              ),
            );

            if (
              session.userId !== identity.userId ||
              session.sessionId !== identity.sessionId ||
              !this.matches(original)
            ) {
              return this.required();
            }

            return await this.finalizeWithinLock(
              original,
              session,
              this.now(),
              async (evidence, isCurrent, onAdopted) => {
                const current = (): boolean => isCurrent();

                if (!this.eligible(authorization) || !current()) {
                  return false;
                }

                return adoption(
                  evidence,
                  current,
                  onAdopted,
                );
              },
              (committed, finalized) =>
                this.retainBoundRestorationWrite(
                  expected,
                  committed,
                  finalized,
                  identity,
                ),
            );
          } catch {
            return this.required();
          }
        },
      );
    } catch {
      return denied();
    }
  }

  googleLogin(
    challenge: BrowserGoogleChallengeEvidence,
    credential: string,
    googleApi: GoogleExecutionApi,
    adoption?: LockHeldSessionAdoption,
    eligibility?: () => boolean,
  ) {
    const operationAdoption =
      adoption ?? this.adoptSession;

    const evidence = Object.freeze({
      contextSlot: challenge.contextSlot,
      contextRevision: challenge.contextRevision,
      challengeSlot: challenge.challengeSlot,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
    });

    const validChallenge = (
      metadata: BrowserCoordinationMetadata,
    ): boolean => (
      metadata.context.slot === evidence.contextSlot &&
      metadata.context.revision === evidence.contextRevision &&
      this.withinLifetime(metadata.context.expiresAt) &&
      this.withinLifetime(evidence.expiresAt) &&
      typeof evidence.challengeSlot === 'string' &&
      evidence.challengeSlot.length === 64 &&
      /^[0-9a-f]{64}$/.test(evidence.challengeSlot) &&
      evidence.challengeSlot !== metadata.context.slot &&
      evidence.challengeSlot !== metadata.refresh?.slot &&
      evidence.challengeSlot !== metadata.operation?.slot &&
      typeof evidence.nonce === 'string' &&
      evidence.nonce.length > 0 &&
      typeof credential === 'string' &&
      credential.length > 0 &&
      credential.length <= 8192
    );

    return this.preparation.prepareAndExecute(
      'GOOGLE_LOGIN',
      async (
        original,
      ): Promise<BrowserGoogleExecutionResult> => {
        try {
          const operation = original.operation;

          if (
            operation === null ||
            operation.kind !== 'GOOGLE_LOGIN' ||
            !this.matches(original) ||
            !validChallenge(original) ||
            !this.eligible(eligibility)
          ) {
            return this.required();
          }

          const reference = operationReference(original);

          const response =
            parseCoordinatedGoogleAuthenticationResponse(
              await firstValueFrom(
                googleApi.googleLogin(
                  reference,
                  evidence.challengeSlot,
                  evidence.nonce,
                  credential,
                ),
              ),
            );

          const receivedAt = this.now();

          if (!this.matches(original)) {
            return this.required();
          }

          if (response.status === 'AUTHENTICATED') {
            return await this.finalizeWithinLock(
              original,
              response.session,
              receivedAt,
              operationAdoption,
            );
          }

          const enrollment = response.enrollment;

          const candidate =
            acceptGoogleEnrollmentSuccessorMetadata(
              original,
              operation.id,
              enrollment,
            );

          if (
            candidate.operation === null ||
            !this.withinLifetime(
              candidate.operation.expiresAt,
            ) ||
            !this.withinLifetime(
              enrollment.enrollmentExpiresAt,
            ) ||
            enrollment.enrollmentSlot ===
              evidence.challengeSlot ||
            candidate.operation.slot ===
              evidence.challengeSlot
          ) {
            return this.required();
          }

          const expected = Object.freeze({
            predecessorOperationId: operation.id,
            successorOperationId: enrollment.operationId,
            operationExpiresAt:
              enrollment.operationExpiresAt,
            enrollmentExpiresAt:
              enrollment.enrollmentExpiresAt,
            enrollmentSlot: enrollment.enrollmentSlot,
          });

          const verified =
            parseCoordinatedGoogleSuccessorVerificationResponse(
              await firstValueFrom(
                googleApi.verifyGoogleEnrollmentSuccessor(
                  reference,
                  enrollment.operationSlot,
                  expected,
                ),
              ),
            );

          if (
            verified.predecessorOperationId !==
              expected.predecessorOperationId ||
            verified.successorOperationId !==
              expected.successorOperationId ||
            verified.contextRevision !==
              original.context.revision ||
            verified.operationExpiresAt !==
              expected.operationExpiresAt ||
            verified.enrollmentExpiresAt !==
              expected.enrollmentExpiresAt ||
            verified.enrollmentSlot !==
              expected.enrollmentSlot ||
            !this.matches(original) ||
            !this.withinLifetime(
              enrollment.enrollmentExpiresAt,
            )
          ) {
            return this.required();
          }

          // Persist only the verified successor metadata.
          // Never persist the enrollment token or nonce.
          if (!this.save(candidate)) {
            return this.required();
          }

          const confirmation = await firstValueFrom(
            googleApi.confirmOperation(
              operationReference(candidate),
              'GOOGLE_ENROLLMENT',
            ),
          );

          assertOperationConfirmation(
            candidate,
            confirmation,
          );

          if (
            !this.matches(candidate) ||
            !this.withinLifetime(
              enrollment.enrollmentExpiresAt,
            )
          ) {
            return this.required();
          }

          const available = Object.freeze({
            kind: 'ENROLLMENT_AVAILABLE' as const,
            operationId: enrollment.operationId,
            contextSlot: candidate.context.slot,
            contextRevision: candidate.context.revision,
            enrollmentSlot: enrollment.enrollmentSlot,
            enrollmentExpiresAt:
              enrollment.enrollmentExpiresAt,
            token: enrollment.token,
            fullName: enrollment.fullName,
          });

          this.#enrollmentEvidence.add(available);

          return available;
        } catch {
          return this.required();
        }
      },
      metadata => this.eligible(eligibility) &&
        validChallenge(metadata),
    );
  }

  completeGoogleEnrollment(
    evidence: BrowserGoogleEnrollmentEvidence,
    username: string,
    fallbackName: string | null,
    enrollmentApi: EnrollmentExecutionApi,
    adoption?: LockHeldSessionAdoption,
    eligibility?: () => boolean,
  ) {
    const operationAdoption =
      adoption ?? this.adoptSession;

    return this.preparation.runExistingOperation(
      async (): Promise<BrowserSessionExecutionResult> => {
        if (!this.eligible(eligibility)) {
          return this.required();
        }

        if (
          !evidence ||
          !this.#enrollmentEvidence.has(evidence)
        ) {
          return this.required();
        }

        const current = this.storage.read();

        if (current.kind !== 'AVAILABLE') {
          return this.required();
        }

        const original = current.metadata;

        if (
          original.operation?.kind !== 'GOOGLE_ENROLLMENT' ||
          original.operation.id !== evidence.operationId ||
          original.context.slot !== evidence.contextSlot ||
          original.context.revision !== evidence.contextRevision ||
          !this.matches(original)
        ) {
          return this.required();
        }

        return this.completeGoogleEnrollmentWithinLock(
          original,
          evidence,
          username,
          fallbackName,
          enrollmentApi,
          operationAdoption,
          eligibility,
        );
      },
    );
  }

  continueGoogleEnrollment(
    operationId: string,
    enrollmentApi: EnrollmentExecutionApi,
    adoption?: LockHeldSessionAdoption,
    eligibility?: () => boolean,
  ) {
    const operationAdoption =
      adoption ?? this.adoptSession;

    return this.preparation.runExistingOperation(
      async (): Promise<BrowserSessionExecutionResult> => {
        if (!this.eligible(eligibility)) {
          return this.required();
        }

        const current = this.storage.read();

        if (current.kind !== 'AVAILABLE') {
          return this.required();
        }

        return this.continueGoogleEnrollmentWithinLock(
          current.metadata,
          operationId,
          enrollmentApi,
          operationAdoption,
          eligibility,
        );
      },
    );
  }

  /**
   * Internal enrollment completion boundary.
   * Caller must retain the exclusive browser lock.
   * Never replay completion after account commitment.
   */
  private async completeGoogleEnrollmentWithinLock(
    original: BrowserCoordinationMetadata,
    evidence: BrowserGoogleEnrollmentEvidence,
    username: string,
    fallbackName: string | null,
    enrollmentApi: EnrollmentExecutionApi,
    adoption: LockHeldSessionAdoption | undefined,
    eligibility?: () => boolean,
  ): Promise<BrowserSessionExecutionResult> {
    try {
      const operation = original.operation;

      if (
        operation === null ||
        operation.kind !== 'GOOGLE_ENROLLMENT' ||
        operation.id !== evidence.operationId ||
        original.context.slot !== evidence.contextSlot ||
        original.context.revision !== evidence.contextRevision ||
        original.preparation != null ||
        !this.matches(original) ||
        !this.withinLifetime(evidence.enrollmentExpiresAt) ||
        Date.parse(evidence.enrollmentExpiresAt) >
          Date.parse(operation.expiresAt) ||
        typeof evidence.enrollmentSlot !== 'string' ||
        evidence.enrollmentSlot.length !== 64 ||
        !/^[0-9a-f]{64}$/.test(evidence.enrollmentSlot) ||
        evidence.enrollmentSlot === original.context.slot ||
        evidence.enrollmentSlot === operation.slot ||
        evidence.enrollmentSlot === original.refresh?.slot ||
        typeof evidence.token !== 'string' ||
        evidence.token.length !== 43 ||
        typeof username !== 'string' ||
        username.length < 3 ||
        username.length > 20 ||
        /[^a-zA-Z0-9_.-]/.test(username)
      ) {
        return this.required();
      }

      const fullName = evidence.fullName ??
        (typeof fallbackName === 'string'
          ? fallbackName.trim()
          : null);

      if (
        typeof fullName !== 'string' ||
        fullName.length < 2 ||
        fullName.length > 100 ||
        /[\x00-\x1f\x7f]/.test(fullName)
      ) {
        return this.required();
      }

      const reference = operationReference(original);

      const status = await firstValueFrom(
        this.api.status(reference, 'GOOGLE_ENROLLMENT'),
      );

      if (
        status.outcome !== 'PENDING' ||
        !hasAuthoritativeStatusRevision(
          'GOOGLE_ENROLLMENT',
          status.outcome,
          original.context.revision,
          status.originalRevision,
          status.contextRevision,
        ) ||
        status.originalRevision !== original.context.revision ||
        status.contextRevision !== original.context.revision ||
        !this.matches(original) ||
        !this.withinLifetime(evidence.enrollmentExpiresAt)
      ) {
        return this.required();
      }

      if (!this.eligible(eligibility)) {
        return this.required();
      }

      // Consume authorization immediately before the
      // account-creation request. Never restore it after
      // an interrupted or rejected mutation.
      if (!this.#enrollmentEvidence.delete(evidence)) {
        return this.required();
      }

      const session = parseCoordinatedSessionResponse(
        await firstValueFrom(
          enrollmentApi.completeGoogleEnrollment(
            reference,
            evidence.enrollmentSlot,
            evidence.token,
            username,
            evidence.fullName === null ? fullName : null,
          ),
        ),
      );

      return await this.finalizeWithinLock(
        original, session, this.now(), adoption,
      );
    } catch {
      return this.required();
    }
  }

  /**
   * Explicit continuation of an already committed account.
   * Requires fresh authoritative status under the browser lock.
   * Does not accept enrollment credentials or create an account.
   */
  private async continueGoogleEnrollmentWithinLock(
    original: BrowserCoordinationMetadata,
    operationId: string,
    enrollmentApi: EnrollmentExecutionApi,
    adoption: LockHeldSessionAdoption | undefined,
    eligibility?: () => boolean,
  ): Promise<BrowserSessionExecutionResult> {
    try {
      const operation = original.operation;

      if (
        operation === null ||
        operation.kind !== 'GOOGLE_ENROLLMENT' ||
        operation.id !== operationId ||
        original.preparation != null ||
        !this.matches(original)
      ) {
        return this.required();
      }

      const reference = operationReference(original);

      const status = await firstValueFrom(
        this.api.status(reference, 'GOOGLE_ENROLLMENT'),
      );

      if (
        status.outcome !== 'ACCOUNT_COMMITTED' ||
        !hasAuthoritativeStatusRevision(
          'GOOGLE_ENROLLMENT',
          status.outcome,
          original.context.revision,
          status.originalRevision,
          status.contextRevision,
        ) ||
        status.originalRevision !== original.context.revision ||
        status.contextRevision !== original.context.revision ||
        !this.matches(original)
      ) {
        return this.required();
      }

      if (!this.eligible(eligibility)) {
        return this.required();
      }

      const session = parseCoordinatedSessionResponse(
        await firstValueFrom(
          enrollmentApi.continueGoogleEnrollment(reference),
        ),
      );

      return await this.finalizeWithinLock(
        original, session, this.now(), adoption,
      );
    } catch {
      return this.required();
    }
  }

  private execute(
    request: SessionRequest,
    adoption?: LockHeldSessionAdoption,
    eligibility?: () => boolean,
    observeIdentity?: EmailLoginIdentityObserver,
  ) {
    const operationAdoption =
      adoption ?? this.adoptSession;

    return this.preparation.prepareAndExecute(
      request.kind,
      async (
        original,
      ): Promise<BrowserSessionExecutionResult> => {
        const operation = original.operation;

        if (
          operation === null ||
          operation.kind !== request.kind ||
          !this.matches(original) ||
          !this.eligible(eligibility)
        ) {
          return this.required();
        }

        const reference = operationReference(original);

        let session: SessionResponse;

        switch (request.kind) {
          case 'EMAIL_LOGIN':
            if (observeIdentity !== undefined) {
              observeIdentity(Object.freeze({
                operationId: operation.id,
                contextRevision: reference.contextRevision,
              }));

              if (
                !this.matches(original) ||
                !this.eligible(eligibility)
              ) {
                return this.required();
              }
            }

            try {
              session = await firstValueFrom(
                this.api.login(
                  reference,
                  request.identifier,
                  request.password,
                ),
              );
            } catch (error: unknown) {
              if (!this.matches(original)) {
                return this.required();
              }

              return Object.freeze({
                kind: 'EMAIL_LOGIN_RECOVERY_REQUIRED' as const,
                operationId: operation.id,
                contextRevision: reference.contextRevision,
                ...(isDefinitiveEmailLoginRejection(error)
                  ? { credentialRejected: true as const }
                  : {}),
              });
            }
            break;

          case 'SESSION_REFRESH':
            if (original.refresh === null) {
              return this.required();
            }

            session = await firstValueFrom(
              this.api.refresh(
                reference,
                original.refresh.slot,
                request.signedEvidence,
              ),
            );

            if (
              session.userId !== request.expectedUserId ||
              session.sessionId !== request.expectedSessionId
            ) {
              return this.required();
            }
            break;

          case 'SESSION_RESTORE':
            if (original.refresh === null) {
              return this.required();
            }

            session = await firstValueFrom(
              this.api.restore(
                reference,
                original.refresh.slot,
              ),
            );
            break;
        }

        return this.finalizeWithinLock(
          original,
          session,
          this.now(),
          operationAdoption,
        );
      },
      () => this.eligible(eligibility),
    );
  }


  /**
   * Internal session finalization boundary.
   * The caller must retain the exclusive browser lock.
   * Never invoke this method as an independent operation.
   */
  /**
   * Internal recovery boundary.
   * Caller must retain the exclusive browser lock.
   * Never use as an independent production entry point.
   */
  /**
   * Acquire the exclusive browser lock before selecting
   * current receipt-bound successor evidence.
   */
  async recoverRestorationSuccessor(
    lock: import('./browser-auth-lock').BrowserAuthLock,
    selectEvidence: () => Readonly<{
      original: BrowserCoordinationMetadata;
      current: BrowserCoordinationMetadata;
      predecessor: Readonly<{
        operationId: string;
        userId: string;
        sessionId: string;
      }>;
    }> | null,
    originalRevision: string,
    recoveryApi: Pick<
      CoordinatedAuthApiService,
      'recoverRestorationSuccessor'
    >,
    authorization: () => boolean,
    adoption: LockHeldSessionAdoption,
  ): Promise<import('./browser-auth-lock').BrowserAuthLockResult<BrowserSessionExecutionResult>> {
    try {
      return await lock.run(async () => {
        if (!this.eligible(authorization)) {
          return this.required();
        }

        const evidence = selectEvidence();

        if (
          evidence === null ||
          !this.eligible(authorization)
        ) {
          return this.required();
        }

        const retained =
          this.interruptedRestorationWriteEvidence(
            evidence.predecessor.operationId,
            originalRevision,
          );

        if (
          !this.matches(evidence.current) &&
          (
            retained === null ||
            retained.predecessor.userId !==
              evidence.predecessor.userId ||
            retained.predecessor.sessionId !==
              evidence.predecessor.sessionId ||
            !sameBrowserMetadata(
              retained.original,
              evidence.original,
            ) ||
            !sameBrowserMetadata(
              retained.current,
              evidence.current,
            ) ||
            !this.matches(retained.finalized)
          )
        ) {
          return this.required();
        }

        return this.recoverRestorationSuccessorWithinLock(
          evidence.original,
          evidence.current,
          evidence.predecessor,
          originalRevision,
          recoveryApi,
          authorization,
          adoption,
        );
      });
    } catch {
      return Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    }
  }

  #interruptedRestorationWrite: Readonly<{
    original: BrowserCoordinationMetadata;
    current: BrowserCoordinationMetadata;
    finalized: BrowserCoordinationMetadata;
    predecessor: Readonly<{
      operationId: string;
      userId: string;
      sessionId: string;
    }>;
    originalRevision: string;
  }> | null = null;

  /**
   * Non-secret retry evidence only.
   * Never sufficient to authorize credential adoption.
   */
  interruptedRestorationWriteEvidence(
    operationId: string,
    originalRevision: string,
  ) {
    try {
      const evidence = this.#interruptedRestorationWrite;

      if (
        evidence === null ||
        evidence.predecessor.operationId !== operationId ||
        evidence.originalRevision !== originalRevision ||
        evidence.current.operation === null ||
        evidence.finalized.refresh === null ||
        !this.withinLifetime(
          evidence.current.operation.expiresAt,
        ) ||
        !this.withinLifetime(
          evidence.finalized.context.expiresAt,
        ) ||
        !this.withinLifetime(
          evidence.finalized.refresh.expiresAt,
        ) ||
        (
          !this.matches(evidence.current) &&
          !this.matches(evidence.finalized)
        )
      ) {
        return null;
      }

      return evidence;
    } catch {
      return null;
    }
  }

  discardConsumedRestorationWriteEvidence(
    operationId: string,
    originalRevision: string,
    userId: string,
    sessionId: string,
    finalized: BrowserCoordinationMetadata,
  ): void {
    const evidence = this.#interruptedRestorationWrite;

    if (
      evidence !== null &&
      evidence.predecessor.operationId === operationId &&
      evidence.originalRevision === originalRevision &&
      evidence.predecessor.userId === userId &&
      evidence.predecessor.sessionId === sessionId &&
      sameBrowserMetadata(evidence.finalized, finalized)
    ) {
      this.#interruptedRestorationWrite = null;
    }
  }

  async recoverRestorationSuccessorWithinLock(
    original: BrowserCoordinationMetadata,
    current: BrowserCoordinationMetadata,
    predecessor: Readonly<{
      operationId: string;
      userId: string;
      sessionId: string;
    }>,
    originalRevision: string,
    recoveryApi: Pick<
      CoordinatedAuthApiService,
      'recoverRestorationSuccessor'
    >,
    authorization: () => boolean,
    adoption: LockHeldSessionAdoption,
  ): Promise<BrowserSessionExecutionResult> {
    try {
      const operation = current.operation;

      const identity = Object.freeze({
        operationId: predecessor.operationId,
        userId: predecessor.userId,
        sessionId: predecessor.sessionId,
      });

      const candidate = selectRestorationSuccessorCandidate(
        identity.operationId,
        originalRevision,
        operation?.id,
        operation?.kind,
        current.context.revision,
        current.refresh?.generation,
      );

      const eligible = () =>
        this.eligible(authorization);

      const retainedWrite =
        this.interruptedRestorationWriteEvidence(
          identity.operationId,
          originalRevision,
        );

      const retryFinalized =
        retainedWrite !== null &&
        retainedWrite.predecessor.userId === identity.userId &&
        retainedWrite.predecessor.sessionId === identity.sessionId &&
        sameBrowserMetadata(retainedWrite.original, original) &&
        sameBrowserMetadata(retainedWrite.current, current) &&
        this.matches(retainedWrite.finalized);

      const matchesRecoverySnapshot = () =>
        retryFinalized
          ? retainedWrite !== null &&
            this.#interruptedRestorationWrite === retainedWrite &&
            this.matches(retainedWrite.finalized)
          : this.matches(current);

      if (
        operation === null ||
        candidate === null ||
        original.operation !== null ||
        original.preparation != null ||
        current.preparation != null ||
        original.refresh === null ||
        current.refresh === null ||
        original.context.revision !==
          candidate.preparedRevision ||
        original.version !== current.version ||
        original.refresh.generation !== '0' ||
        (
          candidate.localPhase === 'PREPARED_REVISION' &&
          original.refresh.slot !== current.refresh.slot
        ) ||
        (
          candidate.localPhase === 'COMMITTED_REVISION' &&
          original.refresh.slot === current.refresh.slot
        ) ||
        original.context.slot !== current.context.slot ||
        original.context.expiresAt !==
          current.context.expiresAt ||
        original.refresh.expiresAt !==
          current.refresh.expiresAt ||
        !this.withinLifetime(operation.expiresAt) ||
        !this.withinLifetime(current.context.expiresAt) ||
        !this.withinLifetime(current.refresh.expiresAt) ||
        !eligible() ||
        !matchesRecoverySnapshot()
      ) {
        return this.required();
      }

      const reference = Object.freeze({
        ...operationReference(current),
        contextRevision: candidate.committedRevision,
      });

      const receivedAt = this.now();

      const session = await firstValueFrom(
        recoveryApi.recoverRestorationSuccessor(
          reference,
          originalRevision,
          operation.id,
          identity,
        ),
      );

      if (
        !eligible() ||
        !matchesRecoverySnapshot() ||
        !this.accessCredentialCurrent(session, receivedAt)
      ) {
        return this.required();
      }

      const verified = await firstValueFrom(
        this.api.status(reference, 'SESSION_RESTORE'),
      );

      if (
        !eligible() ||
        !matchesRecoverySnapshot() ||
        !this.withinLifetime(operation.expiresAt) ||
        !this.accessCredentialCurrent(session, receivedAt) ||
        !hasAuthoritativeStatusRevision(
          'SESSION_RESTORE',
          verified.outcome,
          candidate.preparedRevision,
          verified.originalRevision,
          verified.contextRevision,
        ) ||
        verified.originalRevision !== candidate.preparedRevision
      ) {
        return this.required();
      }

      const finalized = acceptRecoveredRestorationMetadata(
        original,
        current,
        identity,
        originalRevision,
        session,
        verified,
      );

      if (
        !eligible() ||
        !matchesRecoverySnapshot()
      ) {
        return this.required();
      }

      if (
        retryFinalized &&
        (
          retainedWrite === null ||
          !sameBrowserMetadata(
            retainedWrite.finalized,
            finalized,
          )
        )
      ) {
        return this.required();
      }

      const retained = this.#interruptedRestorationWrite;

      if (
        retained !== null &&
        (
          retained.predecessor.operationId !==
            identity.operationId ||
          retained.predecessor.userId !== identity.userId ||
          retained.predecessor.sessionId !== identity.sessionId ||
          retained.originalRevision !== originalRevision ||
          retained.current.operation?.id !== operation.id
        )
      ) {
        return this.required();
      }

      this.#interruptedRestorationWrite = Object.freeze({
        original,
        current,
        finalized,
        predecessor: identity,
        originalRevision,
      });

      if (retryFinalized) {
        if (
          !eligible() ||
          !this.matches(finalized) ||
          !this.notification.publish() ||
          !this.matches(finalized)
        ) {
          return this.required();
        }
      } else if (!this.save(finalized)) {
        return this.required();
      }

      const evidence = Object.freeze({
        kind: 'SESSION_FINALIZED' as const,
        session,
        receivedAt,
        metadata: finalized,
      });

      let active = true;

      const isCurrent = () =>
        active &&
        this.matches(finalized) &&
        this.withinLifetime(finalized.context.expiresAt) &&
        finalized.refresh !== null &&
        this.withinLifetime(finalized.refresh.expiresAt) &&
        this.accessCredentialCurrent(session, receivedAt);

      try {
        if (
          !eligible() ||
          !isCurrent() ||
          !await adoption(evidence, isCurrent) ||
          !isCurrent()
        ) {
          return this.required();
        }

        return evidence;
      } finally {
        active = false;
      }
    } catch {
      return this.required();
    }
  }

  private retainBoundRestorationWrite(
    original: BrowserCoordinationMetadata,
    committed: BrowserCoordinationMetadata,
    finalized: BrowserCoordinationMetadata,
    predecessor: Readonly<{
      operationId: string;
      userId: string;
      sessionId: string;
    }>,
  ): boolean {
    try {
      const originalRevision = (
        BigInt(original.context.revision) - 1n
      ).toString();

      const operation = committed.operation;

      if (
        original.operation !== null ||
        original.preparation != null ||
        original.refresh?.generation !== '0' ||
        operation === null ||
        operation.kind !== 'SESSION_RESTORE' ||
        operation.id === predecessor.operationId ||
        committed.refresh?.generation !== '1' ||
        finalized.operation !== null ||
        finalized.preparation != null ||
        finalized.refresh?.generation !== '1' ||
        !this.matches(committed) ||
        !this.withinLifetime(operation.expiresAt) ||
        !this.withinLifetime(finalized.context.expiresAt) ||
        !this.withinLifetime(finalized.refresh.expiresAt) ||
        !sameBrowserMetadata(
          { ...committed, operation: null },
          finalized,
        )
      ) {
        return false;
      }

      const candidate = selectRestorationSuccessorCandidate(
        predecessor.operationId,
        originalRevision,
        operation.id,
        operation.kind,
        committed.context.revision,
        committed.refresh.generation,
      );

      if (candidate === null) {
        return false;
      }

      const retained = this.#interruptedRestorationWrite;

      if (
        retained !== null &&
        (
          retained.predecessor.operationId !==
            predecessor.operationId ||
          retained.predecessor.userId !==
            predecessor.userId ||
          retained.predecessor.sessionId !==
            predecessor.sessionId ||
          retained.originalRevision !== originalRevision ||
          retained.current.operation?.id !== operation.id
        )
      ) {
        return false;
      }

      this.#interruptedRestorationWrite = Object.freeze({
        original,
        current: committed,
        finalized,
        predecessor,
        originalRevision,
      });

      return true;
    } catch {
      return false;
    }
  }

  private async finalizeWithinLock(
    original: BrowserCoordinationMetadata,
    session: SessionResponse,
    receivedAt: number,
    adoption: LockHeldSessionAdoption | undefined =
      this.adoptSession,
    beforeFinalWrite?: (
      committed: BrowserCoordinationMetadata,
      finalized: BrowserCoordinationMetadata,
    ) => boolean,
  ): Promise<BrowserSessionExecutionResult> {
    const operation = original.operation;

    if (
      operation === null ||
      operation.kind === 'GOOGLE_CHALLENGE' ||
      original.preparation != null
    ) {
      return this.required();
    }

    const kind = operation.kind;

    if (
      !this.matches(original) ||
      !this.withinLifetime(session.sessionExpiresAt) ||
      !this.accessCredentialCurrent(session, receivedAt)
    ) {
      return this.required();
    }

    const committed = acceptCommittedSessionMetadata(
      original,
      operation.id,
      session,
    );

    const committedReference =
      operationReference(committed);

    const status = await firstValueFrom(
      this.api.status(
        committedReference,
        kind,
      ),
    );

    if (
      status.outcome !== 'SESSION_COMMITTED' ||
      !hasAuthoritativeStatusRevision(
        kind,
        status.outcome,
        original.context.revision,
        status.originalRevision,
        status.contextRevision,
      ) ||
      status.originalRevision !== original.context.revision ||
      status.contextRevision !==
        committed.context.revision ||
      !this.matches(original) ||
      !this.withinLifetime(session.sessionExpiresAt) ||
      !this.accessCredentialCurrent(session, receivedAt)
    ) {
      return this.required();
    }

    // Persist validated non-secret session metadata
    // before acknowledging delivery. Retain the
    // operation marker throughout acknowledgement.
    if (!this.save(committed)) {
      return this.required();
    }

    const acknowledgement = await firstValueFrom(
      this.api.acknowledge(
        committedReference,
        kind,
      ),
    );

    if (
      acknowledgement.acknowledged !== true ||
      acknowledgement.outcome !== 'SESSION' ||
      !this.matches(committed)
    ) {
      return this.required();
    }

    const verified = await firstValueFrom(
      this.api.status(
        committedReference,
        kind,
      ),
    );

    if (
      verified.outcome !== 'ACKNOWLEDGED' ||
      !hasAuthoritativeStatusRevision(
        kind,
        verified.outcome,
        original.context.revision,
        verified.originalRevision,
        verified.contextRevision,
      ) ||
      verified.originalRevision !== original.context.revision ||
      verified.contextRevision !==
        committed.context.revision ||
      !this.matches(committed)
    ) {
      return this.required();
    }

    const finalized =
      acceptAcknowledgedSessionMetadata(
        original,
        committed,
        {
          operationId: operation.id,
          acknowledged: acknowledgement.acknowledged,
          outcome: acknowledgement.outcome,
          verifiedOutcome: verified.outcome,
          contextRevision: verified.contextRevision,
        },
      );

    if (
      !this.accessCredentialCurrent(session, receivedAt) ||
      (
        beforeFinalWrite !== undefined &&
        beforeFinalWrite(committed, finalized) !== true
      ) ||
      !this.save(finalized) ||
      !this.accessCredentialCurrent(session, receivedAt)
    ) {
      return this.required();
    }

    // Access credentials are returned in memory only.
    // Application state activation is a separate step.
    const evidence = Object.freeze({
      kind: 'SESSION_FINALIZED' as const,
      session,
      receivedAt,
      metadata: finalized,
    });

    let adoptionActive = true;

    const isCurrent = (): boolean => (
      adoptionActive &&
      this.matches(finalized) &&
      this.accessCredentialCurrent(session, receivedAt)
    );

    try {
      if (!isCurrent()) {
        return this.required();
      }

      if (adoption !== undefined) {
        const adopted = await adoption(
          evidence,
          isCurrent,
        );

        if (adopted !== true || !isCurrent()) {
          return this.required();
        }
      }

      return evidence;
    } catch {
      return this.required();
    } finally {
      adoptionActive = false;
    }
  }

  private eligible(eligibility?: () => boolean): boolean {
    try {
      return eligibility === undefined || eligibility() === true;
    } catch {
      return false;
    }
  }

  private accessCredentialCurrent(
    session: SessionResponse,
    receivedAt: number,
  ): boolean {
    const now = this.now();
    const expiresAt = receivedAt + session.expiresIn * 1000;

    return (
      Number.isSafeInteger(receivedAt) &&
      receivedAt >= 0 &&
      Number.isSafeInteger(now) &&
      now >= receivedAt &&
      Number.isSafeInteger(session.expiresIn) &&
      session.expiresIn > 0 &&
      Number.isSafeInteger(expiresAt) &&
      now < expiresAt &&
      now < Date.parse(session.sessionExpiresAt)
    );
  }

  private withinLifetime(expiresAt: string): boolean {
    const now = this.now();

    return Number.isFinite(now) &&
      now < Date.parse(expiresAt);
  }

  private matches(
    expected: BrowserCoordinationMetadata,
  ): boolean {
    const current = this.storage.read();

    return (
      current.kind === 'AVAILABLE' &&
      sameBrowserMetadata(current.metadata, expected) &&
      this.withinLifetime(expected.context.expiresAt) &&
      (
        expected.operation === null ||
        this.withinLifetime(expected.operation.expiresAt)
      ) &&
      (
        expected.refresh === null ||
        this.withinLifetime(expected.refresh.expiresAt)
      )
    );
  }

  private save(
    metadata: BrowserCoordinationMetadata,
  ): boolean {
    return (
      this.withinLifetime(metadata.context.expiresAt) &&
      (
        metadata.operation === null ||
        this.withinLifetime(metadata.operation.expiresAt)
      ) &&
      (
        metadata.refresh === null ||
        this.withinLifetime(metadata.refresh.expiresAt)
      ) &&
      this.storage.write(metadata) === 'SAVED' &&
      this.notification.publish() &&
      this.matches(metadata)
    );
  }

  private required(): Readonly<{
    kind: 'RECOVERY_REQUIRED';
  }> {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}
