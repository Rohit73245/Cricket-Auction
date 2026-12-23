import {
  BrowserLogoutReloadAcknowledgement,
  type LogoutReloadAcknowledgementOutcome,
  type LogoutReloadAcknowledgementState,
} from './browser-logout-reload-acknowledgement';

import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import type {
  LocalRevocationFinalizationState,
  LocalRevocationFinalizationOutcome,
} from './browser-local-revocation-finalizer';

import {
  BrowserRevokedSessionReconciliation,
  type BrowserRevocationReconciliationOutcome,
  type RevocationReconciliationState,
} from './browser-revoked-session-reconciliation';

import {
  BrowserLogoutRecovery,
  type BrowserLogoutRecoveryOutcome,
} from './browser-logout-recovery';

import {
  BrowserLogoutExecution,
  type BrowserLogoutExecutionOutcome,
  type BrowserLogoutAcknowledgementOutcome,
  type LogoutExecutionState,
} from './browser-logout-execution';

import { BrowserStartupReadiness, type StartupReadiness } from './browser-startup-readiness';

import type { BrowserAuthLockResult } from './browser-auth-lock';

import { Injectable, inject } from '@angular/core';

import {
  BrowserEmailCompletionReceiptStore,
  type EmailCompletionOutcome,
} from './browser-email-completion-receipt';

import { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

import { BrowserAuthRuntimeService } from './browser-auth-runtime.service';

import {
  BrowserContextInitialization,
  type ContextInitializationResult,
} from './browser-context-initialization';

import { BrowserDurablePreparation } from './browser-durable-preparation';

import {
  BrowserOperationReconciliation,
  type OperationReconciliationResult,
} from './browser-operation-reconciliation';

import {
  BrowserOperationRecovery,
  type ExplicitRecoveryResult,
} from './browser-operation-recovery';

import {
  BrowserSessionExecution,
  type BrowserSessionExecutionResult,
  type BrowserGoogleExecutionResult,
  type BrowserGoogleChallengeEvidence,
  type BrowserGoogleEnrollmentEvidence,
  type LockHeldSessionAdoption,
} from './browser-session-execution';

import { CoordinatedRuntimeAdoptionService } from './coordinated-runtime-adoption.service';

import type { SessionAdoptionTarget } from './coordinated-session-adoption.service';
import type { RefreshExecutionIdentity } from './coordinated-session-adoption.service';

import {
  BrowserSessionReconciliation,
  type SessionMetadataReconciliationResult,
} from './browser-session-reconciliation';

import { BrowserGoogleChallengeExecution } from './browser-google-challenge-execution';

import {
  BrowserPreparationRecovery,
  type PreparationRecoveryResult,
} from './browser-preparation-recovery';

import {
  BrowserEmailLoginFailureFinalization,
  type EmailLoginFailureFinalizationResult,
} from './browser-email-login-failure-finalization';

import {
  BrowserEmailCompletionBoundary,
  type EmailCompletionBoundaryResult,
} from './browser-email-completion-boundary';

interface CoordinationComponents {
  readonly revokedSessionReconciliation: BrowserRevokedSessionReconciliation;

  readonly logoutExecution: BrowserLogoutExecution;
  readonly logoutRecovery: BrowserLogoutRecovery;
  readonly logoutReloadAcknowledgement: BrowserLogoutReloadAcknowledgement;

  readonly recoveryLock: import('./browser-auth-lock').BrowserAuthLock;

  readonly emailCompletionBoundary: BrowserEmailCompletionBoundary;
  readonly emailLoginFailure: BrowserEmailLoginFailureFinalization;
  readonly notification: Readonly<{
    publish(): boolean;
  }>;
  readonly preparationRecovery: BrowserPreparationRecovery;
  readonly startup: BrowserStartupReadiness;
  readonly googleChallenge: BrowserGoogleChallengeExecution;
  readonly context: BrowserContextInitialization;
  readonly preparation: BrowserDurablePreparation;
  readonly operationStatus: BrowserOperationReconciliation;
  readonly operationRecovery: BrowserOperationRecovery;
  readonly sessionExecution: BrowserSessionExecution;
  readonly sessionReconciliation: BrowserSessionReconciliation;
}

/**
 * Internal composition boundary for coordinated authentication.
 *
 * Construction does not execute authentication requests.
 * All components share one browser coordination runtime.
 * No production authentication activation or legacy fallback.
 */
@Injectable({ providedIn: 'root' })
export class BrowserAuthCoordinationService {
  readonly #revocationRestriction = inject(BrowserRevocationRestriction);

  revocationRecoveryRequired(): boolean {
    return this.#revocationRestriction.required();
  }

  readonly #runtime = inject(BrowserAuthRuntimeService);
  readonly #api = inject(CoordinatedAuthApiService);
  readonly #runtimeAdoption = inject(CoordinatedRuntimeAdoptionService);

  readonly #emailCompletionReceipts = new BrowserEmailCompletionReceiptStore();

  #components: CoordinationComponents | null = null;

  /**
   * Internal routing hint only.
   * A retained outcome does not authorize recovery completion.
   */
  emailCompletionOutcome(
    operationId: string,
    originalRevision: string,
  ): EmailCompletionOutcome | null {
    try {
      return this.#emailCompletionReceipts.completionOutcome(operationId, originalRevision);
    } catch {
      return null;
    }
  }

  verifyEmailRecoveryCompletion(
    operationId: string,
    originalRevision: string,
    isCurrent: () => boolean,
  ): Promise<BrowserAuthLockResult<EmailCompletionBoundaryResult>> {
    return this.executeCoordination((components) =>
      components.emailCompletionBoundary.verifyCompletion(operationId, originalRevision, isCurrent),
    );
  }

  consumeConfirmedEmailRecoveryReceipt(
    operationId: string,
    originalRevision: string,
    isCurrent: () => boolean,
  ): boolean {
    try {
      const components = this.components();

      return (
        components !== null &&
        components.emailCompletionBoundary.consumeConfirmedReceipt(
          operationId,
          originalRevision,
          isCurrent,
        )
      );
    } catch {
      return false;
    }
  }

  hasConfirmedEmailRecoveryReceipt(
    operationId: string,
    originalRevision: string,
    isCurrent: () => boolean,
  ): boolean {
    try {
      const components = this.components();

      return (
        components !== null &&
        components.emailCompletionBoundary.hasConfirmedReceipt(
          operationId,
          originalRevision,
          isCurrent,
        )
      );
    } catch {
      return false;
    }
  }

  completeEmailRecovery(
    operationId: string,
    originalRevision: string,
    isCurrent: () => boolean,
    release: () => boolean,
    retainReceipt?: boolean,
  ): Promise<BrowserAuthLockResult<EmailCompletionBoundaryResult>> {
    return this.executeCoordination((components) =>
      components.emailCompletionBoundary.complete(
        operationId,
        originalRevision,
        isCurrent,
        release,
        ...(retainReceipt === undefined ? ([] as const) : ([retainReceipt] as const)),
      ),
    );
  }

  private components(): CoordinationComponents | null {
    const result = this.#runtime.initialize();

    if (result.kind !== 'AVAILABLE') {
      this.#components = null;
      return null;
    }

    if (this.#components !== null) {
      return this.#components;
    }

    const { lock, storage, notification, newRequestId } = result.runtime;

    const preparation = new BrowserDurablePreparation(
      lock,
      storage,
      notification,
      this.#api,
      newRequestId,
    );

    this.#components = Object.freeze({
      revokedSessionReconciliation: new BrowserRevokedSessionReconciliation(
        lock,
        storage,
        this.#api,
        Date.now,
        this.#revocationRestriction,
      ),
      logoutReloadAcknowledgement: new BrowserLogoutReloadAcknowledgement(
        lock,
        storage,
        this.#api,
        Date.now,
        this.#revocationRestriction,
      ),
      logoutRecovery: new BrowserLogoutRecovery(
        lock,
        storage,
        this.#api,
        Date.now,
        this.#revocationRestriction,
      ),
      logoutExecution: new BrowserLogoutExecution(
        lock,
        storage,
        this.#api,
        newRequestId,
        Date.now,
        this.#revocationRestriction,
      ),
      notification,
      emailCompletionBoundary: new BrowserEmailCompletionBoundary(
        lock,
        storage,
        this.#emailCompletionReceipts,
        this.#api,
      ),
      preparationRecovery: new BrowserPreparationRecovery(lock, storage, this.#api),
      startup: new BrowserStartupReadiness(
        lock,
        storage,
        Date.now,
        this.#revocationRestriction,
        this.#runtime.invalidationRevision,
      ),
      context: new BrowserContextInitialization(lock, storage, notification, this.#api),
      preparation,
      googleChallenge: new BrowserGoogleChallengeExecution(
        preparation,
        storage,
        notification,
        this.#api,
      ),
      operationStatus: new BrowserOperationReconciliation(lock, storage, this.#api),
      operationRecovery: new BrowserOperationRecovery(
        lock,
        storage,
        this.#api,
        Date.now,
        this.#emailCompletionReceipts,
      ),
      emailLoginFailure: new BrowserEmailLoginFailureFinalization(
        lock,
        storage,
        notification,
        this.#api,
        Date.now,
        this.#emailCompletionReceipts,
      ),
      sessionExecution: new BrowserSessionExecution(preparation, storage, notification, this.#api),
      recoveryLock: lock,
      sessionReconciliation: new BrowserSessionReconciliation(
        lock,
        storage,
        notification,
        this.#api,
        Date.now,
        this.#emailCompletionReceipts,
      ),
    });

    return this.#components;
  }

  private async executeSession<T extends BrowserGoogleExecutionResult>(
    target: SessionAdoptionTarget,
    requiredMode: SessionAdoptionTarget['mode'],
    operation: (
      execution: BrowserSessionExecution,
      adoption: LockHeldSessionAdoption,
      eligibility: () => boolean,
    ) => Promise<BrowserAuthLockResult<T>>,
    refreshIdentity?: RefreshExecutionIdentity,
    workflowCurrent?: () => boolean,
  ): Promise<BrowserAuthLockResult<T>> {
    if (this.#revocationRestriction.required()) {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    let expected: SessionAdoptionTarget;

    try {
      expected = Object.freeze({
        generation: target.generation,
        lifecycleId: target.lifecycleId,
        mode: target.mode,
      });

      if (
        expected.mode !== requiredMode ||
        !Number.isSafeInteger(expected.generation) ||
        expected.generation < 0 ||
        (requiredMode === 'ESTABLISH'
          ? expected.lifecycleId !== null
          : expected.lifecycleId === null ||
            !Number.isSafeInteger(expected.lifecycleId) ||
            expected.lifecycleId < 0)
      ) {
        return Object.freeze({
          kind: 'UNAVAILABLE' as const,
        });
      }
    } catch {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    let components: CoordinationComponents | null;

    try {
      components = this.components();
    } catch {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    if (components === null) {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    const execution = components.sessionExecution;

    const workflowEligible = (): boolean => {
      try {
        return workflowCurrent === undefined || workflowCurrent() === true;
      } catch {
        return false;
      }
    };

    const execute = (adoption: LockHeldSessionAdoption, eligibility: () => boolean) => {
      const guardedAdoption: LockHeldSessionAdoption =
        workflowCurrent === undefined
          ? adoption
          : (evidence, isCurrent, onAdopted) => {
              const current = (): boolean => workflowEligible() && isCurrent();

              return current() ? adoption(evidence, current, onAdopted) : Promise.resolve(false);
            };

      return operation(
        execution,
        guardedAdoption,
        () => !this.#revocationRestriction.required() && workflowEligible() && eligibility(),
      );
    };

    return refreshIdentity === undefined
      ? this.#runtimeAdoption.execute<T>(expected, execute)
      : this.#runtimeAdoption.execute<T>(expected, execute, refreshIdentity);
  }

  executeLogin(
    target: SessionAdoptionTarget,
    identifier: string,
    password: string,
    observeIdentity?: (
      identity: Readonly<{
        operationId: string;
        contextRevision: string;
      }>,
    ) => void,
  ): Promise<BrowserAuthLockResult<BrowserSessionExecutionResult>> {
    return this.executeSession(target, 'ESTABLISH', (execution, adoption, eligibility) =>
      observeIdentity === undefined
        ? execution.login(identifier, password, adoption, eligibility)
        : execution.login(identifier, password, adoption, eligibility, observeIdentity),
    );
  }

  executeRefresh(
    target: SessionAdoptionTarget,
    signedEvidence: string,
    expectedUserId: string,
    expectedSessionId: string,
  ): Promise<BrowserAuthLockResult<BrowserSessionExecutionResult>> {
    return this.executeSession(
      target,
      'REFRESH',
      (execution, adoption, eligibility) =>
        execution.refresh(signedEvidence, expectedUserId, expectedSessionId, adoption, eligibility),
      Object.freeze({
        userId: expectedUserId,
        sessionId: expectedSessionId,
        signedEvidence,
      }),
    );
  }

  executeRestore(
    target: SessionAdoptionTarget,
  ): Promise<BrowserAuthLockResult<BrowserSessionExecutionResult>> {
    return this.executeSession(target, 'ESTABLISH', (execution, adoption, eligibility) =>
      execution.restore(adoption, eligibility),
    );
  }

  /**
   * Controlled restoration of the exact acknowledged
   * email-login recovery owner.
   *
   * Evidence is memory-only. Runtime adoption and the
   * backend independently verify authorization.
   * This method does not release recovery ownership.
   */
  readonly #confirmedRestorations = new WeakMap<
    object,
    Readonly<{
      operationId: string;
      originalRevision: string;
      runtimeRevision: ReturnType<BrowserAuthCoordinationService['invalidationRevision']>;
      receipt: NonNullable<ReturnType<BrowserEmailCompletionReceiptStore['find']>>;
    }>
  >();

  hasInterruptedRestorationSuccessor(operationId: string, originalRevision: string): boolean {
    try {
      const components = this.components();

      if (components === null) {
        return false;
      }

      const receipt = this.#emailCompletionReceipts.find(operationId, originalRevision);

      if (receipt === null || !this.#emailCompletionReceipts.retainsAcknowledgedReceipt(receipt)) {
        return false;
      }

      return (
        components.sessionReconciliation.acknowledgedSuccessorRecoveryEvidence(
          operationId,
          originalRevision,
        ) !== null ||
        components.sessionExecution.interruptedRestorationWriteEvidence(
          operationId,
          originalRevision,
        ) !== null
      );
    } catch {
      return false;
    }
  }

  async executeAcknowledgedLoginRestoration(
    generation: number,
    operationId: string,
    originalRevision: string,
  ): Promise<BrowserAuthLockResult<BrowserSessionExecutionResult>> {
    const unavailable = Object.freeze({
      kind: 'UNAVAILABLE' as const,
    });

    if (this.#revocationRestriction.required()) {
      return unavailable;
    }

    try {
      if (!Number.isSafeInteger(generation) || generation < 0) {
        return unavailable;
      }

      const components = this.components();

      if (components === null) {
        return unavailable;
      }

      const evidence = components.sessionReconciliation.acknowledgedRestorationEvidence(
        operationId,
        originalRevision,
      );

      const successorEvidence =
        evidence === null
          ? components.sessionReconciliation.acknowledgedSuccessorRecoveryEvidence(
              operationId,
              originalRevision,
            )
          : null;

      const interruptedWrite =
        evidence === null && successorEvidence === null
          ? components.sessionExecution.interruptedRestorationWriteEvidence(
              operationId,
              originalRevision,
            )
          : null;

      const receipt = this.#emailCompletionReceipts.find(operationId, originalRevision);

      if (
        (evidence === null && successorEvidence === null && interruptedWrite === null) ||
        receipt === null ||
        !this.#emailCompletionReceipts.retainsAcknowledgedReceipt(receipt)
      ) {
        return unavailable;
      }

      const target: SessionAdoptionTarget = Object.freeze({
        generation,
        lifecycleId: null,
        mode: 'ESTABLISH',
      });

      const predecessor =
        evidence?.predecessor ?? successorEvidence?.predecessor ?? interruptedWrite?.predecessor;

      const originalMetadata =
        evidence?.metadata ?? successorEvidence?.originalMetadata ?? interruptedWrite?.original;

      if (predecessor === undefined || originalMetadata === undefined) {
        return unavailable;
      }

      const identity = Object.freeze({
        ...predecessor,
        originalRevision,
      });

      const runtimeRevision = this.invalidationRevision();

      const result = await this.#runtimeAdoption.executeRecovery(
        target,
        identity,
        (adoption, eligibility) => {
          const authorized = () =>
            !this.#revocationRestriction.required() &&
            this.#emailCompletionReceipts.retainsAcknowledgedReceipt(receipt) &&
            eligibility();

          if (evidence !== null) {
            return components.sessionExecution.restoreAcknowledgedLogin(
              evidence.metadata,
              evidence.predecessor,
              this.#api,
              authorized,
              adoption,
            );
          }

          return components.sessionExecution.recoverRestorationSuccessor(
            components.recoveryLock,
            () => {
              const selected =
                components.sessionReconciliation.acknowledgedSuccessorRecoveryEvidence(
                  operationId,
                  originalRevision,
                );

              if (interruptedWrite !== null) {
                const retained = components.sessionExecution.interruptedRestorationWriteEvidence(
                  operationId,
                  originalRevision,
                );

                if (
                  retained !== interruptedWrite ||
                  retained.predecessor.userId !== identity.userId ||
                  retained.predecessor.sessionId !== identity.sessionId ||
                  !authorized()
                ) {
                  return null;
                }

                return Object.freeze({
                  original: retained.original,
                  current: retained.current,
                  predecessor: retained.predecessor,
                });
              }

              if (
                selected === null ||
                successorEvidence === null ||
                selected.metadata.operation?.id !== successorEvidence.metadata.operation?.id ||
                selected.predecessor.userId !== identity.userId ||
                selected.predecessor.sessionId !== identity.sessionId ||
                !authorized()
              ) {
                return null;
              }

              return Object.freeze({
                original: selected.originalMetadata,
                current: selected.metadata,
                predecessor: selected.predecessor,
              });
            },
            originalRevision,
            this.#api,
            authorized,
            adoption,
          );
        },
      );

      if (result.kind !== 'COMPLETED') {
        return result;
      }

      if (result.value.kind !== 'SESSION_FINALIZED') {
        return result;
      }

      // Authentication adoption changes the local generation.
      // Confirm the original receipt and runtime independently.
      if (
        !this.isAvailable() ||
        !this.isCurrent(runtimeRevision) ||
        !this.#emailCompletionReceipts.retainsAcknowledgedReceipt(receipt) ||
        result.value.session.userId !== identity.userId ||
        result.value.session.sessionId !== identity.sessionId ||
        !components.sessionReconciliation.confirmsRestoredMetadata(result.value.metadata) ||
        result.value.metadata.operation !== null ||
        result.value.metadata.preparation !== null ||
        result.value.metadata.refresh?.generation !== '1' ||
        result.value.metadata.context.slot !== originalMetadata.context.slot ||
        result.value.metadata.context.revision !==
          (BigInt(originalMetadata.context.revision) + 1n).toString()
      ) {
        return Object.freeze({
          kind: 'UNCONFIRMED' as const,
        });
      }

      this.#confirmedRestorations.set(
        result.value,
        Object.freeze({
          operationId,
          originalRevision,
          runtimeRevision,
          receipt,
        }),
      );

      return result;
    } catch {
      return Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    }
  }

  /**
   * Verify exact restoration completion evidence.
   * This does not consume the receipt or release ownership.
   */
  hasConfirmedAcknowledgedRestoration(
    operationId: string,
    originalRevision: string,
    result: BrowserSessionExecutionResult,
  ): boolean {
    try {
      if (result.kind !== 'SESSION_FINALIZED') {
        return false;
      }

      const confirmation = this.#confirmedRestorations.get(result);

      if (
        confirmation === undefined ||
        confirmation.operationId !== operationId ||
        confirmation.originalRevision !== originalRevision ||
        !this.isAvailable() ||
        !this.isCurrent(confirmation.runtimeRevision) ||
        !this.#emailCompletionReceipts.retainsAcknowledgedReceipt(confirmation.receipt)
      ) {
        return false;
      }

      const components = this.components();

      return (
        components !== null &&
        components.sessionReconciliation.confirmsRestoredMetadata(result.metadata) &&
        this.isCurrent(confirmation.runtimeRevision) &&
        this.#emailCompletionReceipts.retainsAcknowledgedReceipt(confirmation.receipt)
      );
    } catch {
      return false;
    }
  }

  /**
   * Consume exact confirmed restoration evidence once.
   *
   * The caller must independently verify authenticated
   * recovery ownership. This method does not release it.
   */
  consumeConfirmedAcknowledgedRestoration(
    operationId: string,
    originalRevision: string,
    result: BrowserSessionExecutionResult,
    ownsAuthenticatedRecovery: () => boolean,
  ): boolean {
    try {
      if (result.kind !== 'SESSION_FINALIZED' || !ownsAuthenticatedRecovery()) {
        return false;
      }

      const confirmation = this.#confirmedRestorations.get(result);

      if (
        confirmation === undefined ||
        !this.hasConfirmedAcknowledgedRestoration(operationId, originalRevision, result) ||
        !ownsAuthenticatedRecovery() ||
        this.#confirmedRestorations.get(result) !== confirmation ||
        !this.isCurrent(confirmation.runtimeRevision) ||
        !this.#emailCompletionReceipts.retainsAcknowledgedReceipt(confirmation.receipt)
      ) {
        return false;
      }

      const components = this.components();

      if (
        components === null ||
        !ownsAuthenticatedRecovery() ||
        !this.isCurrent(confirmation.runtimeRevision) ||
        !this.#emailCompletionReceipts.consumeAfterVerifiedRelease(confirmation.receipt)
      ) {
        return false;
      }

      this.#confirmedRestorations.delete(result);

      components.sessionExecution.discardConsumedRestorationWriteEvidence(
        operationId,
        originalRevision,
        result.session.userId,
        result.session.sessionId,
        result.metadata,
      );

      return true;
    } catch {
      return false;
    }
  }

  executeGoogleLogin(
    target: SessionAdoptionTarget,
    challenge: BrowserGoogleChallengeEvidence,
    credential: string,
    workflowCurrent?: () => boolean,
  ): Promise<BrowserAuthLockResult<BrowserGoogleExecutionResult>> {
    return this.executeSession(
      target,
      'ESTABLISH',
      (execution, adoption, eligibility) =>
        execution.googleLogin(challenge, credential, this.#api, adoption, eligibility),
      undefined,
      workflowCurrent,
    );
  }

  executeGoogleEnrollment(
    target: SessionAdoptionTarget,
    evidence: BrowserGoogleEnrollmentEvidence,
    username: string,
    fallbackName: string | null,
    workflowCurrent?: () => boolean,
  ): Promise<BrowserAuthLockResult<BrowserSessionExecutionResult>> {
    return this.executeSession(
      target,
      'ESTABLISH',
      (execution, adoption, eligibility) =>
        execution.completeGoogleEnrollment(
          evidence,
          username,
          fallbackName,
          this.#api,
          adoption,
          eligibility,
        ),
      undefined,
      workflowCurrent,
    );
  }

  executeGoogleEnrollmentContinuation(
    target: SessionAdoptionTarget,
    operationId: string,
  ): Promise<BrowserAuthLockResult<BrowserSessionExecutionResult>> {
    return this.executeSession(target, 'ESTABLISH', (execution, adoption, eligibility) =>
      execution.continueGoogleEnrollment(operationId, this.#api, adoption, eligibility),
    );
  }

  /**
   * Initialize or confirm the browser context using
   * the existing shared coordination lock.
   *
   * No session adoption or legacy fallback.
   */
  async initializeContext(): Promise<BrowserAuthLockResult<ContextInitializationResult>> {
    if (this.#revocationRestriction.required()) {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    try {
      const components = this.components();

      if (components === null) {
        return Object.freeze({
          kind: 'UNAVAILABLE' as const,
        });
      }

      return await components.context.initialize();
    } catch {
      return Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    }
  }

  /**
   * Controlled non-adopting coordination operations.
   * No automatic retries or legacy fallback.
   */
  private async executeCoordination<T>(
    operation: (components: CoordinationComponents) => Promise<BrowserAuthLockResult<T>>,
    allowRevocationRecovery = false,
  ): Promise<BrowserAuthLockResult<T>> {
    if (this.#revocationRestriction.required() && !allowRevocationRecovery) {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    let components: CoordinationComponents | null;

    try {
      components = this.components();
    } catch {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    if (components === null) {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    try {
      return await operation(components);
    } catch {
      return Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    }
  }

  /**
   * Internal coordinated logout entry point.
   * Production workflow activation remains separate.
   */
  executeCoordinatedLogout(
    state: LogoutExecutionState,
  ): Promise<BrowserAuthLockResult<BrowserLogoutExecutionOutcome>> {
    return this.executeRevocationCoordination((components) =>
      components.logoutExecution.run(state),
    );
  }

  /**
   * Read-only interrupted logout outcome discovery.
   */
  inspectCoordinatedLogout(): Promise<BrowserAuthLockResult<BrowserLogoutRecoveryOutcome>> {
    return this.executeRevocationCoordination((components) => components.logoutRecovery.inspect());
  }

  /**
   * Explicit acknowledgement recovery for a credential-free
   * reconstructed anonymous application instance.
   *
   * This cannot authorize authenticated-session clearing.
   */
  acknowledgeReloadedCoordinatedLogout(
    state: LogoutReloadAcknowledgementState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<LogoutReloadAcknowledgementOutcome>> {
    return this.executeRevocationCoordination((components) => {
      const revision = this.#runtime.invalidationRevision();

      return components.logoutReloadAcknowledgement.run(
        state,
        expectedOperationId,
        expectedOriginalRevision,
        () => this.#runtime.isCurrent(revision),
      );
    });
  }

  /**
   * Explicit cookie-bound recovery of an already-revoked
   * pending logout in a reconstructed anonymous instance.
   */
  recoverReloadedCoordinatedLogout(
    state: LogoutReloadAcknowledgementState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<LogoutReloadAcknowledgementOutcome>> {
    return this.executeRevocationCoordination((components) => {
      const revision = this.#runtime.invalidationRevision();

      return components.logoutReloadAcknowledgement.run(
        state,
        expectedOperationId,
        expectedOriginalRevision,
        () => this.#runtime.isCurrent(revision),
        true,
      );
    });
  }


  /**
   * Explicit read-only discovery of expired logout recovery.
   * The existing restricted coordination boundary is retained.
   */
  inspectExpiredCoordinatedLogout() {
    return this.executeRevocationCoordination((components) =>
      components.logoutReloadAcknowledgement.inspectExpired(),
    );
  }

  /**
   * Explicit recovery through the dedicated restricted route.
   * The runtime revision is captured for the entire workflow.
   */
  resolveExpiredCoordinatedLogout(
    state: LogoutReloadAcknowledgementState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ) {
    return this.executeRevocationCoordination((components) => {
      const revision = this.#runtime.invalidationRevision();

      return components.logoutReloadAcknowledgement.resolveExpired(
        state,
        expectedOperationId,
        expectedOriginalRevision,
        () => this.#runtime.isCurrent(revision),
      );
    });
  }

  /**
   * Explicit, exactly bound preparation cancellation.
   */
  cancelCoordinatedLogoutPreparation(
    expectedRequestId: string,
  ): Promise<BrowserAuthLockResult<BrowserLogoutRecoveryOutcome>> {
    return this.executeRevocationCoordination((components) =>
      components.logoutRecovery.cancelPreparation(expectedRequestId),
    );
  }

  /**
   * Explicit pending logout recovery for the exact
   * operation retained in this application instance.
   */
  resumeCoordinatedLogout(
    state: LogoutExecutionState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<BrowserLogoutExecutionOutcome>> {
    return this.executeRevocationCoordination((components) =>
      components.logoutExecution.resumePending(
        state,
        expectedOperationId,
        expectedOriginalRevision,
      ),
    );
  }

  /**
   * Explicit committed logout acknowledgement.
   * Original operation and session identity required.
   */
  acknowledgeCoordinatedLogout(
    state: LogoutExecutionState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<BrowserLogoutAcknowledgementOutcome>> {
    return this.executeRevocationCoordination((components) =>
      components.logoutExecution.acknowledgeCommitted(
        state,
        expectedOperationId,
        expectedOriginalRevision,
      ),
    );
  }

  /**
   * Explicit reconciliation of an exactly identified
   * already-revoked session.
   */
  reconcileCoordinatedRevokedSession(
    state: RevocationReconciliationState,
    expectedSessionId: string,
  ): Promise<BrowserAuthLockResult<BrowserRevocationReconciliationOutcome>> {
    return this.executeRevocationCoordination((components) =>
      components.revokedSessionReconciliation.run(state, expectedSessionId),
    );
  }

  /**
   * Complete local logout only after an exact verified
   * server acknowledgement and persisted final snapshot.
   */
  finalizeAcknowledgedLogout(
    state: LocalRevocationFinalizationState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<LocalRevocationFinalizationOutcome>> {
    return this.executeRevocationCoordination((components) =>
      components.logoutExecution.finalizeAcknowledged(
        state,
        expectedOperationId,
        expectedOriginalRevision,
      ),
    );
  }

  /**
   * Complete local clearing after exact authoritative
   * revocation reconciliation.
   */
  // Internal bridge: the automatic inspection already owns the shared lock.
  // Reuse the same reconciliation instance, receipt and recovery owner.
  async reconcileInspectedRevokedSessionLocked(
    state: LocalRevocationFinalizationState,
    sessionId: string,
    original: import('./browser-coordination-metadata.policy').BrowserCoordinationMetadata,
    eligible: () => boolean,
    current: () => boolean,
    expiredEvidence?: string,
  ): Promise<LocalRevocationFinalizationOutcome> {
    const components = this.components();
    if (components === null || !eligible() || !current()) {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }
    if (expiredEvidence !== undefined) {
      return components.revokedSessionReconciliation.reconcileAndFinalizeAfterInspectionLocked(
        state,
        sessionId,
        original,
        eligible,
        current,
        expiredEvidence,
      );
    }

    return components.revokedSessionReconciliation.reconcileAndFinalizeAfterInspectionLocked(
      state,
      sessionId,
      original,
      eligible,
      current,
    );
  }

  finalizeReconciledRevokedSession(
    state: LocalRevocationFinalizationState,
    expectedSessionId: string,
    expectedOriginalRevision: string,
  ): Promise<BrowserAuthLockResult<LocalRevocationFinalizationOutcome>> {
    return this.executeRevocationCoordination((components) =>
      components.revokedSessionReconciliation.finalizeReconciled(
        state,
        expectedSessionId,
        expectedOriginalRevision,
      ),
    );
  }

  private executeRevocationCoordination<T>(
    operation: (components: CoordinationComponents) => Promise<BrowserAuthLockResult<T>>,
  ): Promise<BrowserAuthLockResult<T>> {
    return this.executeCoordination(operation, true);
  }

  inspectOperation(
    expected?: Readonly<{
      operationId: string;
      contextRevision: string;
    }>,
  ): Promise<BrowserAuthLockResult<OperationReconciliationResult>> {
    return this.executeCoordination((components) =>
      expected === undefined
        ? components.operationStatus.inspect()
        : components.operationStatus.inspect(expected),
    );
  }

  recoverOperation(operationId: string): Promise<BrowserAuthLockResult<ExplicitRecoveryResult>> {
    return this.executeCoordination((components) =>
      components.operationRecovery.recover(operationId),
    );
  }

  reconcileSession(
    operationId: string,
    expectedContextRevision?: string,
  ): Promise<BrowserAuthLockResult<SessionMetadataReconciliationResult>> {
    return this.executeCoordination((components) =>
      expectedContextRevision === undefined
        ? components.sessionReconciliation.reconcile(operationId)
        : components.sessionReconciliation.reconcile(operationId, expectedContextRevision),
    );
  }

  acknowledgeAndReconcileSession(
    operationId: string,
    expectedContextRevision?: string,
  ): Promise<BrowserAuthLockResult<SessionMetadataReconciliationResult>> {
    return this.executeCoordination((components) =>
      expectedContextRevision === undefined
        ? components.sessionReconciliation.acknowledgeAndReconcile(operationId)
        : components.sessionReconciliation.acknowledgeAndReconcile(
            operationId,
            expectedContextRevision,
          ),
    );
  }

  recoverAndFinalizeOperation(
    operationId: string,
    expectedContextRevision?: string,
  ): Promise<BrowserAuthLockResult<ExplicitRecoveryResult>> {
    return this.executeCoordination((components) =>
      expectedContextRevision === undefined
        ? components.operationRecovery.recoverAndFinalize(operationId, components.notification)
        : components.operationRecovery.recoverAndFinalize(
            operationId,
            components.notification,
            expectedContextRevision,
          ),
    );
  }

  /**
   * Explicit, non-adopting finalization of an exact
   * email-login operation.
   *
   * Does not replay authentication, release restrictions,
   * revoke unrelated sessions or fall back to legacy APIs.
   */
  finalizeEmailLoginFailure(
    operationId: string,
    expectedContextRevision?: string,
  ): Promise<BrowserAuthLockResult<EmailLoginFailureFinalizationResult>> {
    return this.executeCoordination((components) =>
      expectedContextRevision === undefined
        ? components.emailLoginFailure.finalize(operationId)
        : components.emailLoginFailure.finalize(operationId, expectedContextRevision),
    );
  }

  finalizeEmailLoginFailureWithReceipt(
    operationId: string,
    contextRevision: string,
  ): Promise<BrowserAuthLockResult<EmailLoginFailureFinalizationResult>> {
    return this.executeCoordination((components) =>
      components.emailLoginFailure.finalize(operationId, contextRevision, true),
    );
  }

  /**
   * Best-effort memory cleanup only.
   * Never authorizes authentication restriction release.
   */
  confirmEmailLoginFailureReceipt(operationId: string, contextRevision: string): boolean {
    try {
      const components = this.components();

      return (
        components !== null &&
        components.emailLoginFailure.confirmReceipt(operationId, contextRevision)
      );
    } catch {
      return false;
    }
  }

  acknowledgeEmailLoginFailureReceipt(operationId: string, contextRevision: string): boolean {
    try {
      const components = this.components();

      return (
        components !== null &&
        components.emailLoginFailure.acknowledgeReceipt(operationId, contextRevision)
      );
    } catch {
      return false;
    }
  }

  discoverPreparation(): Promise<BrowserAuthLockResult<PreparationRecoveryResult>> {
    return this.executeCoordination((components) => components.preparationRecovery.discover());
  }

  cancelPreparation(
    operationId: string,
  ): Promise<BrowserAuthLockResult<PreparationRecoveryResult>> {
    return this.executeCoordination((components) =>
      components.preparationRecovery.cancel(operationId),
    );
  }

  issueGoogleChallenge(): ReturnType<BrowserGoogleChallengeExecution['issue']> {
    return this.executeCoordination((components) => components.googleChallenge.issue());
  }

  async inspectStartup(): Promise<BrowserAuthLockResult<StartupReadiness>> {
    const components = this.components();

    if (components === null) {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    return components.startup.inspect();
  }

  isAvailable(): boolean {
    return this.components() !== null;
  }

  get invalidationRevision() {
    return this.#runtime.invalidationRevision;
  }

  isCurrent(revision: bigint): boolean {
    return this.#runtime.isCurrent(revision);
  }
}
