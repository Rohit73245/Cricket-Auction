import { selectEmailRecoveryAction } from './coordinated-email-recovery-routing.policy';

import { computed, Injector, inject, Injectable, signal } from '@angular/core';

import { firstValueFrom } from 'rxjs';
import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import {
  createCoordinatedEmailRecoveryTarget,
  type CoordinatedEmailRecoveryTarget,
} from './coordinated-recovery-ownership.policy';

import {
  PRODUCTION_COORDINATED_AUTH,
} from '../config/production-coordinated-auth.config';

import {
  ProductionLogoutRecoveryService,
} from './production-logout-recovery.service';

import {
  ProductionOrdinaryRecoveryService,
} from './production-ordinary-recovery.service';

import {
  CoordinatedAuthStartupService,
} from '../coordination/coordinated-auth-startup.service';

export type DedicatedRecoveryResult =
  'RECOVERED' | 'NOT_REQUIRED' | 'NO_CREDENTIAL' | 'BUSY' | 'UNCONFIRMED' | 'STATE_CHANGED';

/**
 * Application-instance restriction following unconfirmed
 * authentication session compensation.
 *
 * Retains at most one failed-session access credential
 * privately in memory. Never persists credentials.
 * Route changes must not reset this restriction.
 */
@Injectable({ providedIn: 'root' })
export class AuthRecoveryService {
  readonly #productionCoordinated = inject(
    PRODUCTION_COORDINATED_AUTH,
  );

  readonly #injector = inject(Injector);

  readonly #revocationRestriction = inject(BrowserRevocationRestriction);
  readonly #retrying = signal(false);
  readonly retrying = this.#retrying.asReadonly();

  readonly #required = signal(false);

  // Keep public authentication restricted until the
  // outer coordinated completion result is confirmed.
  readonly #completionPending = signal(false);

  // Conflicting recovery ownership must never be
  // silently discarded by successful recovery of
  // the original target.
  readonly #ownershipConflict = signal(false);

  readonly recoveryOwnershipConflict = this.#ownershipConflict.asReadonly();

  readonly #pendingCredential = signal<string | null>(null);

  readonly #coordinatedTarget = signal<CoordinatedEmailRecoveryTarget | null>(null);

  readonly coordinatedRecoveryTarget = this.#coordinatedTarget.asReadonly();

  // Independent recovery owners contribute to the public
  // restriction. Neither owner may release the other.
  readonly required = computed(
    () => this.#required() || this.#completionPending() || this.#revocationRestriction.required(),
  );


  /**
   * Independent recovery ownership is not eligible for
   * automatic startup-fence release.
   */
  readonly hasIndependentRecoveryRestriction = computed(
    () =>
      this.#required() ||
      this.#completionPending() ||
      this.#ownershipConflict() ||
      this.#retrying() ||
      this.#pendingCredential() !== null ||
      this.#coordinatedTarget() !== null,
  );

  /**
   * Presentation-only classification for an existing
   * Google preparation. Does not authorize authentication.
   */
  isOnlyPendingStartupInspection(): boolean {
    return (
      !this.hasIndependentRecoveryRestriction() &&
      !this.hasPendingCoordinatedRecovery() &&
      this.#revocationRestriction.isOnlyPendingStartupInspection()
    );
  }

  readonly hasRecoveryCredential = computed(() => this.#pendingCredential() !== null);

  // A coordinated recovery action does not require
  // reconstruction of a legacy recovery credential.
  readonly hasRecoveryAction = computed(
    () =>
      this.#productionCoordinated ||
      this.hasRecoveryCredential(),
  );

  readonly hasPendingCoordinatedRecovery = computed(() => {
    if (!this.#productionCoordinated) {
      return false;
    }

    const state = this.#injector.get(AuthStateService);

    if (state.status() !== 'ANONYMOUS') {
      return false;
    }

    const startup =
      this.#injector.get(CoordinatedAuthStartupService);

    switch (startup.result()) {
      case 'PREPARATION_RECOVERY_REQUIRED':
      case 'OPERATION_RECOVERY_REQUIRED':
      case 'RESTORATION_REQUIRED':
      case 'RECOVERY_REQUIRED':
      case 'SUPERSEDED':
      case 'UNCONFIRMED':
      case 'UNAVAILABLE':
      case 'BUSY':
        return true;

      default:
        return false;
    }
  });

  readonly recoveryActionRequired = computed(
    () =>
      this.required() ||
      this.hasPendingCoordinatedRecovery(),
  );

  /**
   * Retain ownership of an exact interrupted email-login
   * operation without replacing an existing recovery target.
   *
   * Local ownership is not authoritative server evidence.
   */
  requireCoordinatedEmailRecovery(
    operationId: string,
    contextRevision: string,
    generation: number,
  ): boolean {
    const target = createCoordinatedEmailRecoveryTarget(operationId, contextRevision, generation);

    if (target === null) {
      return false;
    }

    const state = this.#injector.get(AuthStateService);

    if (
      state.status() !== 'ANONYMOUS' ||
      state.getSessionLifecycleId() !== null ||
      !state.isCurrentGeneration(generation)
    ) {
      return false;
    }

    if (this.#completionPending() && !this.#required()) {
      this.#ownershipConflict.set(true);
      return false;
    }

    if (this.#required()) {
      const current = this.#coordinatedTarget();

      const sameTarget =
        current !== null &&
        current.operationId === target.operationId &&
        current.contextRevision === target.contextRevision &&
        current.generation === target.generation;

      if (!sameTarget) {
        this.#ownershipConflict.set(true);
      }

      return sameTarget;
    }

    this.#coordinatedTarget.set(target);
    this.#required.set(true);

    return true;
  }

  requireRecovery(accessToken?: string): void {
    // Preserve the original recovery target.
    // A later activation must not replace it.
    if (this.#completionPending()) {
      this.#required.set(true);
      this.#ownershipConflict.set(true);
      return;
    }

    if (this.#required()) {
      if (this.#coordinatedTarget() !== null) {
        this.#ownershipConflict.set(true);
      }

      return;
    }

    if (
      typeof accessToken === 'string' &&
      accessToken.length <= 4096 &&
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(accessToken) &&
      !/\\s/.test(accessToken)
    ) {
      this.#pendingCredential.set(accessToken);
    }

    // Missing or malformed credentials still require
    // authentication to remain restricted.
    this.#required.set(true);
  }

  /**
   * Explicit recovery only. Never refresh, rotate,
   * clear cookies, or mutate an unrelated local session.
   */
  /**
   * Explicit coordinated failure recovery.
   *
   * Only the exact owned operation may release this
   * restriction after authoritative finalization.
   *
   * Never replay authentication or release legacy
   * session recovery restrictions.
   */
  /**
   * Read-only recovery routing for the exact owned
   * email-login operation. Inspection never releases
   * a restriction or mutates a session.
   */
  async inspectCoordinatedEmailRecovery() {
    const restricted = () =>
      Object.freeze({
        kind: 'KEEP_RESTRICTED' as const,
      });

    const target = this.#coordinatedTarget();

    if (
      this.#revocationRestriction.required() ||
      target === null ||
      !this.#required() ||
      this.#ownershipConflict() ||
      this.#retrying()
    ) {
      return restricted();
    }

    this.#retrying.set(true);

    try {
      const state = this.#injector.get(AuthStateService);
      const coordination = this.#injector.get(BrowserAuthCoordinationService);

      const current = (): boolean =>
        !this.#revocationRestriction.required() &&
        this.#required() &&
        !this.#ownershipConflict() &&
        this.#coordinatedTarget() === target &&
        this.#pendingCredential() === null &&
        state.status() === 'ANONYMOUS' &&
        state.getSessionLifecycleId() === null &&
        state.isCurrentGeneration(target.generation);

      if (!current() || !coordination.isAvailable()) {
        return restricted();
      }

      const revision = coordination.invalidationRevision();

      const runtimeCurrent = (): boolean =>
        coordination.isAvailable() && coordination.isCurrent(revision);

      if (!current() || !runtimeCurrent()) {
        return restricted();
      }

      const result = await coordination.inspectOperation(
        Object.freeze({
          operationId: target.operationId,
          contextRevision: target.contextRevision,
        }),
      );

      if (!current() || !runtimeCurrent() || result.kind !== 'COMPLETED') {
        return restricted();
      }

      const action = selectEmailRecoveryAction(target, result.value);

      if (action === 'KEEP_RESTRICTED' || !current() || !runtimeCurrent()) {
        return restricted();
      }

      return Object.freeze({
        kind: 'ACTION_AVAILABLE' as const,
        action,
        operationId: target.operationId,
        contextRevision: target.contextRevision,
      });
    } catch {
      return restricted();
    } finally {
      this.#retrying.set(false);
    }
  }

  /**
   * Synchronous ownership release for the verified
   * browser-lock completion boundary.
   *
   * The caller must supply the exact captured target
   * and current runtime and authentication guards.
   */
  private releaseCoordinatedEmailOwnership(
    target: CoordinatedEmailRecoveryTarget,
    isCurrent: () => boolean,
  ): boolean {
    if (
      !isCurrent() ||
      !this.#required() ||
      this.#ownershipConflict() ||
      this.#coordinatedTarget() !== target ||
      this.#pendingCredential() !== null
    ) {
      return false;
    }

    this.#coordinatedTarget.set(null);
    this.#required.set(false);

    return true;
  }

  /**
   * Read-only authorization for the exact active recovery owner.
   * This does not establish a session or release recovery.
   */
  authorizesCoordinatedRestoration(
    operationId: string,
    originalRevision: string,
    generation: number,
  ): boolean {
    try {
      const target = this.#coordinatedTarget();

      if (
        this.#revocationRestriction.required() ||
        target === null ||
        target.operationId !== operationId ||
        target.contextRevision !== originalRevision ||
        target.generation !== generation ||
        !this.#required() ||
        !this.#retrying() ||
        this.#ownershipConflict() ||
        this.#pendingCredential() !== null
      ) {
        return false;
      }

      const state = this.#injector.get(AuthStateService);

      return (
        state.status() === 'ANONYMOUS' &&
        state.getSessionLifecycleId() === null &&
        state.isCurrentGeneration(generation) &&
        this.#coordinatedTarget() === target &&
        !this.#revocationRestriction.required() &&
        this.#required() &&
        this.#retrying() &&
        !this.#ownershipConflict() &&
        this.#pendingCredential() === null
      );
    } catch {
      return false;
    }
  }

  async retryCoordinatedEmailRecovery(): Promise<DedicatedRecoveryResult> {
    return this.runCoordinatedEmailRecovery(false);
  }

  /**
   * Automatic recovery is restricted to finalizing the
   * exact owned failed email-login operation.
   *
   * Never recover, revoke or restore a committed session
   * through this entry point.
   */
  async finalizeRejectedEmailLogin(
    operationId: string,
    contextRevision: string,
    generation: number,
  ): Promise<DedicatedRecoveryResult> {
    const target = this.#coordinatedTarget();

    if (
      !this.#productionCoordinated ||
      target === null ||
      target.operationId !== operationId ||
      target.contextRevision !== contextRevision ||
      target.generation !== generation
    ) {
      return 'UNCONFIRMED';
    }

    return this.runCoordinatedEmailRecovery(true);
  }

  private async runCoordinatedEmailRecovery(
    failureOnly: boolean,
  ): Promise<DedicatedRecoveryResult> {
    if (this.#revocationRestriction.required()) {
      return 'UNCONFIRMED';
    }

    if (!this.#required()) {
      return 'NOT_REQUIRED';
    }

    if (this.#retrying()) {
      return 'BUSY';
    }

    const target = this.#coordinatedTarget();

    if (target === null) {
      return 'NO_CREDENTIAL';
    }

    if (this.#ownershipConflict()) {
      return 'UNCONFIRMED';
    }

    this.#retrying.set(true);

    let released = false;

    const preserveUncertainty = (): void => {
      if (this.#coordinatedTarget() === null) {
        this.#coordinatedTarget.set(target);
      }

      this.#required.set(true);
      this.#ownershipConflict.set(true);
    };

    try {
      const state = this.#injector.get(AuthStateService);

      const current = (): boolean =>
        !this.#revocationRestriction.required() &&
        this.#required() &&
        !this.#ownershipConflict() &&
        this.#coordinatedTarget() === target &&
        this.#pendingCredential() === null &&
        state.status() === 'ANONYMOUS' &&
        state.getSessionLifecycleId() === null &&
        state.isCurrentGeneration(target.generation);

      if (!current()) {
        return 'STATE_CHANGED';
      }

      const coordination = this.#injector.get(BrowserAuthCoordinationService);

      if (!current()) {
        return 'STATE_CHANGED';
      }

      if (!coordination.isAvailable()) {
        return 'UNCONFIRMED';
      }

      const runtimeRevision = coordination.invalidationRevision();

      const runtimeCurrent = (): boolean =>
        coordination.isAvailable() && coordination.isCurrent(runtimeRevision);

      if (!runtimeCurrent()) {
        return 'UNCONFIRMED';
      }

      if (!current()) {
        return 'STATE_CHANGED';
      }

      const restoreAcknowledged = async (): Promise<DedicatedRecoveryResult> => {
        if (!current()) {
          return 'STATE_CHANGED';
        }

        if (!runtimeCurrent()) {
          return 'UNCONFIRMED';
        }

        this.#completionPending.set(true);

        const restoration = await coordination.executeAcknowledgedLoginRestoration(
          target.generation,
          target.operationId,
          target.contextRevision,
        );

        if (restoration.kind === 'BUSY') {
          return 'BUSY';
        }

        if (restoration.kind !== 'COMPLETED' || restoration.value.kind !== 'SESSION_FINALIZED') {
          return 'UNCONFIRMED';
        }

        const result = restoration.value;
        const adoptedGeneration = state.getGeneration();
        const adoptedLifecycle = state.getSessionLifecycleId();

        const authenticatedCurrent = (): boolean =>
          !this.#revocationRestriction.required() &&
          runtimeCurrent() &&
          adoptedGeneration === target.generation + 1 &&
          adoptedLifecycle !== null &&
          state.status() === 'AUTHENTICATED' &&
          state.isCurrentGeneration(adoptedGeneration) &&
          state.getSessionLifecycleId() === adoptedLifecycle &&
          state.account()?.id === result.session.userId &&
          state.getServerSessionId() === result.session.sessionId;

        const ownsAuthenticatedRecovery = (): boolean =>
          authenticatedCurrent() &&
          this.#required() &&
          this.#retrying() &&
          this.#completionPending() &&
          !this.#ownershipConflict() &&
          this.#coordinatedTarget() === target &&
          this.#pendingCredential() === null;

        if (
          !ownsAuthenticatedRecovery() ||
          !coordination.hasConfirmedAcknowledgedRestoration(
            target.operationId,
            target.contextRevision,
            result,
          ) ||
          !ownsAuthenticatedRecovery()
        ) {
          return 'UNCONFIRMED';
        }

        if (
          !coordination.consumeConfirmedAcknowledgedRestoration(
            target.operationId,
            target.contextRevision,
            result,
            ownsAuthenticatedRecovery,
          )
        ) {
          return 'UNCONFIRMED';
        }

        released = true;

        if (
          !ownsAuthenticatedRecovery() ||
          !this.releaseCoordinatedEmailOwnership(target, ownsAuthenticatedRecovery)
        ) {
          preserveUncertainty();
          return 'UNCONFIRMED';
        }

        if (
          !authenticatedCurrent() ||
          this.#ownershipConflict() ||
          this.#required() ||
          this.#coordinatedTarget() !== null ||
          this.#pendingCredential() !== null
        ) {
          preserveUncertainty();
          return 'UNCONFIRMED';
        }

        return 'RECOVERED';
      };

      const retainedOutcome = coordination.emailCompletionOutcome(
        target.operationId,
        target.contextRevision,
      );

      if (!current()) {
        return 'STATE_CHANGED';
      }

      if (!runtimeCurrent()) {
        return 'UNCONFIRMED';
      }

      // Automatic failure finalization must never enter
      // acknowledgement, restoration or session recovery.
      if (
        failureOnly &&
        retainedOutcome !== null &&
        retainedOutcome !== 'FAILED'
      ) {
        return 'UNCONFIRMED';
      }

      if (retainedOutcome === 'ACKNOWLEDGED') {
        if (
          coordination.hasInterruptedRestorationSuccessor(
            target.operationId,
            target.contextRevision,
          )
        ) {
          return await restoreAcknowledged();
        }

        const reconciliation = await coordination.reconcileSession(
          target.operationId,
          target.contextRevision,
        );

        if (!current()) {
          return 'STATE_CHANGED';
        }

        if (!runtimeCurrent()) {
          return 'UNCONFIRMED';
        }

        if (reconciliation.kind === 'BUSY') {
          return 'BUSY';
        }

        if (
          reconciliation.kind !== 'COMPLETED' ||
          reconciliation.value.kind !== 'SESSION_METADATA_RECONCILED' ||
          reconciliation.value.operationId !== target.operationId ||
          reconciliation.value.contextRevision !== (BigInt(target.contextRevision) + 1n).toString()
        ) {
          return 'UNCONFIRMED';
        }

        return await restoreAcknowledged();
      }

      if (
        retainedOutcome !== null &&
        retainedOutcome !== 'FAILED' &&
        retainedOutcome !== 'RECOVERED'
      ) {
        return 'UNCONFIRMED';
      }

      let expectedOutcome: 'FAILED' | 'RECOVERED' =
        retainedOutcome === 'RECOVERED' ? 'RECOVERED' : 'FAILED';

      if (retainedOutcome === null) {
        const inspection = await coordination.inspectOperation(
          Object.freeze({
            operationId: target.operationId,
            contextRevision: target.contextRevision,
          }),
        );

        if (!current()) {
          return 'STATE_CHANGED';
        }

        if (!runtimeCurrent()) {
          return 'UNCONFIRMED';
        }

        if (inspection.kind === 'BUSY') {
          return 'BUSY';
        }

        if (inspection.kind !== 'COMPLETED') {
          return 'UNCONFIRMED';
        }

        const action = selectEmailRecoveryAction(target, inspection.value);

        if (failureOnly && action !== 'FINALIZE_FAILURE') {
          return 'UNCONFIRMED';
        }

        if (!current()) {
          return 'STATE_CHANGED';
        }

        if (!runtimeCurrent()) {
          return 'UNCONFIRMED';
        }

        switch (action) {
          case 'FINALIZE_FAILURE': {
            const result = await coordination.finalizeEmailLoginFailureWithReceipt(
              target.operationId,
              target.contextRevision,
            );

            if (!current()) {
              return 'STATE_CHANGED';
            }

            if (!runtimeCurrent()) {
              return 'UNCONFIRMED';
            }

            if (result.kind === 'BUSY') {
              return 'BUSY';
            }

            if (
              result.kind !== 'COMPLETED' ||
              result.value.kind !== 'FAILURE_FINALIZED' ||
              result.value.operationId !== target.operationId ||
              result.value.contextRevision !== target.contextRevision
            ) {
              return 'UNCONFIRMED';
            }

            expectedOutcome = 'FAILED';
            break;
          }

          case 'RECOVER_SESSION':
          case 'FINALIZE_RECOVERY': {
            const recoveredRevision = BigInt(target.contextRevision) + 2n;

            if (recoveredRevision > 9223372036854775807n) {
              return 'UNCONFIRMED';
            }

            const result = await coordination.recoverAndFinalizeOperation(
              target.operationId,
              target.contextRevision,
            );

            if (!current()) {
              return 'STATE_CHANGED';
            }

            if (!runtimeCurrent()) {
              return 'UNCONFIRMED';
            }

            if (result.kind === 'BUSY') {
              return 'BUSY';
            }

            if (
              action === 'RECOVER_SESSION' &&
              result.kind === 'COMPLETED' &&
              result.value.kind === 'RECOVERY_RESPONSE' &&
              result.value.operationId === target.operationId &&
              result.value.contextRevision === (BigInt(target.contextRevision) + 1n).toString() &&
              result.value.outcome === 'ACKNOWLEDGEMENT_REQUIRED'
            ) {
              const reconciliation = await coordination.acknowledgeAndReconcileSession(
                target.operationId,
                target.contextRevision,
              );

              if (!current()) {
                return 'STATE_CHANGED';
              }

              if (!runtimeCurrent()) {
                return 'UNCONFIRMED';
              }

              if (reconciliation.kind === 'BUSY') {
                return 'BUSY';
              }

              if (
                reconciliation.kind !== 'COMPLETED' ||
                reconciliation.value.kind !== 'SESSION_METADATA_RECONCILED' ||
                reconciliation.value.operationId !== target.operationId ||
                reconciliation.value.contextRevision !==
                  (BigInt(target.contextRevision) + 1n).toString()
              ) {
                return 'UNCONFIRMED';
              }

              return await restoreAcknowledged();
            }

            if (
              result.kind !== 'COMPLETED' ||
              result.value.kind !== 'RECOVERY_FINALIZED' ||
              result.value.operationId !== target.operationId ||
              result.value.contextRevision !== recoveredRevision.toString()
            ) {
              return 'UNCONFIRMED';
            }

            expectedOutcome = 'RECOVERED';
            break;
          }

          case 'RECONCILE_SESSION': {
            const reconciliation = await coordination.reconcileSession(
              target.operationId,
              target.contextRevision,
            );

            if (!current()) {
              return 'STATE_CHANGED';
            }

            if (!runtimeCurrent()) {
              return 'UNCONFIRMED';
            }

            if (reconciliation.kind === 'BUSY') {
              return 'BUSY';
            }

            if (
              reconciliation.kind !== 'COMPLETED' ||
              reconciliation.value.kind !== 'SESSION_METADATA_RECONCILED' ||
              reconciliation.value.operationId !== target.operationId ||
              reconciliation.value.contextRevision !==
                (BigInt(target.contextRevision) + 1n).toString()
            ) {
              return 'UNCONFIRMED';
            }

            return await restoreAcknowledged();
          }

          case 'KEEP_RESTRICTED':
          default:
            return 'UNCONFIRMED';
        }
      }

      if (failureOnly && expectedOutcome !== 'FAILED') {
        return 'UNCONFIRMED';
      }

      const expectedRevision =
        expectedOutcome === 'RECOVERED'
          ? (BigInt(target.contextRevision) + 2n).toString()
          : target.contextRevision;

      if (BigInt(expectedRevision) > 9223372036854775807n) {
        return 'UNCONFIRMED';
      }

      if (!current()) {
        return 'STATE_CHANGED';
      }

      if (!runtimeCurrent()) {
        return 'UNCONFIRMED';
      }

      this.#completionPending.set(true);

      const completionCurrent = (): boolean => current() && runtimeCurrent();

      const completion = await coordination.verifyEmailRecoveryCompletion(
        target.operationId,
        target.contextRevision,
        completionCurrent,
      );

      if (!current()) {
        return 'STATE_CHANGED';
      }

      if (!runtimeCurrent()) {
        return 'UNCONFIRMED';
      }

      if (completion.kind === 'BUSY') {
        return 'BUSY';
      }

      if (
        completion.kind !== 'COMPLETED' ||
        completion.value.kind !== 'COMPLETION_CONFIRMED' ||
        completion.value.operationId !== target.operationId ||
        completion.value.contextRevision !== expectedRevision ||
        completion.value.outcome !== expectedOutcome
      ) {
        return 'UNCONFIRMED';
      }

      if (
        !completionCurrent() ||
        !coordination.hasConfirmedEmailRecoveryReceipt(
          target.operationId,
          target.contextRevision,
          completionCurrent,
        ) ||
        !completionCurrent()
      ) {
        return 'UNCONFIRMED';
      }

      // Consume local evidence only after the outer
      // browser-lock result has been confirmed.
      // Public recovery remains restricted throughout.
      const consumed = coordination.consumeConfirmedEmailRecoveryReceipt(
        target.operationId,
        target.contextRevision,
        completionCurrent,
      );

      if (!consumed) {
        return 'UNCONFIRMED';
      }

      // Evidence has been consumed. Any subsequent
      // uncertainty must preserve a fail-closed restriction.
      released = true;

      if (
        !completionCurrent() ||
        !this.releaseCoordinatedEmailOwnership(target, completionCurrent)
      ) {
        preserveUncertainty();
        return 'UNCONFIRMED';
      }

      if (
        this.#revocationRestriction.required() ||
        this.#ownershipConflict() ||
        this.#required() ||
        this.#coordinatedTarget() !== null ||
        this.#pendingCredential() !== null ||
        !runtimeCurrent() ||
        state.status() !== 'ANONYMOUS' ||
        state.getSessionLifecycleId() !== null ||
        !state.isCurrentGeneration(target.generation)
      ) {
        preserveUncertainty();
        return 'UNCONFIRMED';
      }

      return 'RECOVERED';
    } catch {
      if (released) {
        preserveUncertainty();
      }

      return 'UNCONFIRMED';
    } finally {
      this.#completionPending.set(false);
      this.#retrying.set(false);
    }
  }

  async retryRecovery(): Promise<DedicatedRecoveryResult> {
    if (this.#productionCoordinated) {
      if (this.#retrying()) {
        return 'BUSY';
      }

      if (this.#revocationRestriction.required()) {
        this.#retrying.set(true);

        try {
          const session =
            this.#injector.get(AuthSessionService);

          const recovery =
            this.#injector.get(ProductionLogoutRecoveryService);

          const operation =
            await session.runExclusiveSessionOperation(
              () => recovery.retry(),
            );

          if (operation.kind === 'BUSY') {
            return 'BUSY';
          }

          if (
            operation.value === 'RECOVERED' &&
            this.required()
          ) {
            // Independent recovery owners remain restricted.
            return 'UNCONFIRMED';
          }

          return operation.value;
        } catch {
          return 'UNCONFIRMED';
        } finally {
          this.#retrying.set(false);
        }
      }

      if (this.#coordinatedTarget() !== null) {
        return this.retryCoordinatedEmailRecovery();
      }

      // Independent unresolved recovery ownership must
      // not be bypassed by ordinary reconstructed recovery.
      if (this.required()) {
        return 'UNCONFIRMED';
      }

      this.#retrying.set(true);

      try {
        const session =
          this.#injector.get(AuthSessionService);

        const recovery =
          this.#injector.get(ProductionOrdinaryRecoveryService);

        const operation =
          await session.runExclusiveSessionOperation(
            () => recovery.retry(),
          );

        if (operation.kind === 'BUSY') {
          return 'BUSY';
        }

        if (
          operation.value === 'RECOVERED' &&
          this.required()
        ) {
          return 'UNCONFIRMED';
        }

        return operation.value;
      } catch {
        return 'UNCONFIRMED';
      } finally {
        this.#retrying.set(false);
      }
    }

    if (this.#revocationRestriction.required()) {
      return 'UNCONFIRMED';
    }

    if (!this.#required()) {
      return 'NOT_REQUIRED';
    }

    if (this.#retrying()) {
      return 'BUSY';
    }

    // Coordinated recovery must never use the legacy
    // failed-session credential recovery endpoint.
    if (this.#coordinatedTarget() !== null) {
      return 'NO_CREDENTIAL';
    }

    if (this.#ownershipConflict()) {
      return 'UNCONFIRMED';
    }

    const credential = this.#pendingCredential();

    if (credential === null) {
      return 'NO_CREDENTIAL';
    }

    this.#retrying.set(true);

    try {
      const session = this.#injector.get(AuthSessionService);
      const state = this.#injector.get(AuthStateService);
      const api = this.#injector.get(AuthApiService);

      const operation = await session.runExclusiveSessionOperation(
        async (): Promise<DedicatedRecoveryResult> => {
          const generation = state.getGeneration();

          if (
            this.#revocationRestriction.required() ||
            this.#ownershipConflict() ||
            state.status() !== 'ANONYMOUS' ||
            state.getSessionLifecycleId() !== null
          ) {
            return 'STATE_CHANGED';
          }

          try {
            await firstValueFrom(api.recoverSession(credential));
          } catch {
            return 'UNCONFIRMED';
          }

          if (
            this.#revocationRestriction.required() ||
            this.#ownershipConflict() ||
            !state.isCurrentGeneration(generation) ||
            state.status() !== 'ANONYMOUS' ||
            state.getSessionLifecycleId() !== null ||
            this.#pendingCredential() !== credential
          ) {
            return 'STATE_CHANGED';
          }

          this.#pendingCredential.set(null);
          this.#required.set(false);

          return 'RECOVERED';
        },
      );

      return operation.kind === 'BUSY' ? 'BUSY' : operation.value;
    } catch {
      return 'UNCONFIRMED';
    } finally {
      this.#retrying.set(false);
    }
  }
}
