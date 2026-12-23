import { Injectable, inject } from '@angular/core';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { AuthStateService } from '../state/auth-state.service';

import type { BrowserSessionExecutionResult } from '../coordination/browser-session-execution';

import type { BrowserAuthLockResult } from '../coordination/browser-auth-lock';

import type { DedicatedRecoveryResult } from './auth-recovery.service';

/**
 * Explicit recovery of ordinary interrupted operations.
 *
 * Reconstructed recovery never adopts credentials
 * into an existing authenticated application state.
 *
 * Every mutation requires the corresponding verified
 * lower-level operation and authoritative server evidence.
 */
@Injectable({ providedIn: 'root' })
export class ProductionOrdinaryRecoveryService {
  readonly #coordination = inject(BrowserAuthCoordinationService);

  readonly #startup = inject(CoordinatedAuthStartupService);

  readonly #restriction = inject(BrowserRevocationRestriction);

  readonly #state = inject(AuthStateService);

  private anonymous(generation: number): boolean {
    return (
      this.#state.isCurrentGeneration(generation) &&
      this.#state.status() === 'ANONYMOUS' &&
      this.#state.account() === null &&
      this.#state.getSessionLifecycleId() === null &&
      this.#state.getServerSessionId() === null &&
      this.#state.getAccessToken() === null &&
      this.#state.getAccessTokenForLogout() === null
    );
  }

  async retry(): Promise<DedicatedRecoveryResult> {
    const generation = this.#state.getGeneration();

    const current = (): boolean => this.anonymous(generation) && !this.#restriction.required();

    try {
      if (!current()) {
        return 'UNCONFIRMED';
      }

      const readiness = await this.#startup.reinspect();

      if (!this.anonymous(generation)) {
        return 'STATE_CHANGED';
      }

      if (!current() || this.#startup.result() !== readiness) {
        return 'UNCONFIRMED';
      }

      const revision = this.#coordination.invalidationRevision();

      const permitted = (): boolean => current() && this.#coordination.isCurrent(revision);

      if (!permitted()) {
        return 'UNCONFIRMED';
      }

      switch (readiness) {
        case 'CONTEXT_REQUIRED':
        case 'CONTEXT_CONFIRMATION_REQUIRED':
        case 'CONTEXT_AVAILABLE':
          return 'NOT_REQUIRED';

        case 'RESTORATION_REQUIRED':
          return this.restore(generation);

        case 'PREPARATION_RECOVERY_REQUIRED': {
          const discovery = await this.#coordination.discoverPreparation();

          if (!permitted()) {
            return 'UNCONFIRMED';
          }

          if (discovery.kind === 'BUSY') {
            return 'BUSY';
          }

          if (discovery.kind !== 'COMPLETED' || discovery.value.kind !== 'ABANDONABLE') {
            return 'UNCONFIRMED';
          }

          const operationId = discovery.value.operationId;

          const cancelled = await this.#coordination.cancelPreparation(operationId);

          if (!permitted()) {
            return 'UNCONFIRMED';
          }

          if (cancelled.kind === 'BUSY') {
            return 'BUSY';
          }

          if (
            cancelled.kind !== 'COMPLETED' ||
            cancelled.value.kind !== 'CANCELLED' ||
            cancelled.value.operationId !== operationId
          ) {
            return 'UNCONFIRMED';
          }

          return this.afterRecovery(generation);
        }

        case 'OPERATION_RECOVERY_REQUIRED':
          break;

        default:
          return 'UNCONFIRMED';
      }

      const discovery = await this.#coordination.inspectOperation();

      if (!permitted()) {
        return 'UNCONFIRMED';
      }

      if (discovery.kind === 'BUSY') {
        return 'BUSY';
      }

      if (discovery.kind !== 'COMPLETED' || discovery.value.kind !== 'OPERATION_STATUS') {
        return 'UNCONFIRMED';
      }

      const status = discovery.value;

      if (status.outcome === 'FAILED') {
        const final = await this.#coordination.finalizeEmailLoginFailure(
          status.operationId,
          status.contextRevision,
        );

        if (!permitted()) {
          return 'UNCONFIRMED';
        }

        if (final.kind === 'BUSY') {
          return 'BUSY';
        }

        if (
          final.kind !== 'COMPLETED' ||
          final.value.kind !== 'FAILURE_FINALIZED' ||
          final.value.operationId !== status.operationId
        ) {
          return 'UNCONFIRMED';
        }

        return this.afterRecovery(generation);
      }

      if (status.outcome === 'ACKNOWLEDGED') {
        const final = await this.#coordination.reconcileSession(status.operationId);

        if (!permitted()) {
          return 'UNCONFIRMED';
        }

        if (final.kind === 'BUSY') {
          return 'BUSY';
        }

        if (
          final.kind !== 'COMPLETED' ||
          final.value.kind !== 'SESSION_METADATA_RECONCILED' ||
          final.value.operationId !== status.operationId
        ) {
          return 'UNCONFIRMED';
        }

        return this.afterRecovery(generation);
      }

      if (
        status.outcome !== 'ACCOUNT_COMMITTED' &&
        status.outcome !== 'SESSION_COMMITTED' &&
        status.outcome !== 'RECOVERED' &&
        status.outcome !== 'REPLAY_REVOKED'
      ) {
        // Never replay pending authentication.
        return 'UNCONFIRMED';
      }

      const recovered = await this.#coordination.recoverAndFinalizeOperation(status.operationId);

      if (!permitted()) {
        return 'UNCONFIRMED';
      }

      if (recovered.kind === 'BUSY') {
        return 'BUSY';
      }

      if (
        recovered.kind !== 'COMPLETED' ||
        recovered.value.kind === 'RECOVERY_REQUIRED' ||
        recovered.value.operationId !== status.operationId
      ) {
        return 'UNCONFIRMED';
      }

      if (recovered.value.kind === 'RECOVERY_FINALIZED') {
        if (status.outcome === 'ACCOUNT_COMMITTED') {
          return 'UNCONFIRMED';
        }

        return this.afterRecovery(generation);
      }

      if (recovered.value.kind !== 'RECOVERY_RESPONSE') {
        return 'UNCONFIRMED';
      }

      if (
        status.outcome === 'ACCOUNT_COMMITTED' &&
        recovered.value.outcome === 'CONTINUE_ENROLLMENT' &&
        recovered.value.contextRevision === status.contextRevision
      ) {
        const continuation = await this.#coordination.executeGoogleEnrollmentContinuation(
          {
            generation,
            lifecycleId: null,
            mode: 'ESTABLISH',
          },
          status.operationId,
        );

        return this.adoptedResult(generation, continuation);
      }

      if (
        status.outcome === 'SESSION_COMMITTED' &&
        recovered.value.outcome === 'ACKNOWLEDGEMENT_REQUIRED' &&
        recovered.value.contextRevision === status.contextRevision
      ) {
        const final = await this.#coordination.acknowledgeAndReconcileSession(status.operationId);

        if (!permitted()) {
          return 'UNCONFIRMED';
        }

        if (final.kind === 'BUSY') {
          return 'BUSY';
        }

        if (
          final.kind !== 'COMPLETED' ||
          final.value.kind !== 'SESSION_METADATA_RECONCILED' ||
          final.value.operationId !== status.operationId
        ) {
          return 'UNCONFIRMED';
        }

        return this.afterRecovery(generation);
      }

      return 'UNCONFIRMED';
    } catch {
      return 'UNCONFIRMED';
    }
  }

  private async afterRecovery(generation: number): Promise<DedicatedRecoveryResult> {
    if (!this.anonymous(generation)) {
      return 'STATE_CHANGED';
    }

    const readiness = await this.#startup.reinspect();

    if (
      !this.anonymous(generation) ||
      this.#restriction.required() ||
      this.#startup.result() !== readiness
    ) {
      return 'UNCONFIRMED';
    }

    switch (readiness) {
      case 'CONTEXT_REQUIRED':
      case 'CONTEXT_CONFIRMATION_REQUIRED':
      case 'CONTEXT_AVAILABLE':
        return 'RECOVERED';

      case 'RESTORATION_REQUIRED':
        return this.restore(generation);

      default:
        return 'UNCONFIRMED';
    }
  }

  private async restore(generation: number): Promise<DedicatedRecoveryResult> {
    if (
      !this.anonymous(generation) ||
      this.#restriction.required() ||
      this.#startup.result() !== 'RESTORATION_REQUIRED'
    ) {
      return 'UNCONFIRMED';
    }

    const result = await this.#coordination.executeRestore({
      generation,
      lifecycleId: null,
      mode: 'ESTABLISH',
    });

    return this.adoptedResult(generation, result);
  }

  private adoptedResult(
    generation: number,
    result: BrowserAuthLockResult<BrowserSessionExecutionResult>,
  ): DedicatedRecoveryResult {
    if (result.kind === 'BUSY') {
      return 'BUSY';
    }

    if (
      result.kind === 'COMPLETED' &&
      result.value.kind === 'SESSION_FINALIZED' &&
      !this.#restriction.required() &&
      this.#state.status() === 'AUTHENTICATED' &&
      this.#state.getGeneration() === generation + 1 &&
      this.#state.getSessionLifecycleId() === generation + 1 &&
      this.#state.account()?.id === result.value.session.userId &&
      this.#state.getServerSessionId() === result.value.session.sessionId
    ) {
      return 'RECOVERED';
    }

    return 'UNCONFIRMED';
  }
}
