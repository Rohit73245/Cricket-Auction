import { Injectable, inject } from '@angular/core';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { AuthStateService } from '../state/auth-state.service';

import { ProductionLogoutWorkflowService } from './production-logout-workflow.service';

import type { DedicatedRecoveryResult } from './auth-recovery.service';

import type { LogoutWorkflowResult } from './auth-logout.service';

/**
 * Explicit coordinated logout recovery.
 *
 * The caller owns application session-operation exclusion.
 *
 * Read-only discovery is followed only by its corresponding
 * verified recovery action. Missing metadata, notifications
 * and cached readiness never prove logout.
 */
@Injectable({ providedIn: 'root' })
export class ProductionLogoutRecoveryService {
  readonly #startup = inject(CoordinatedAuthStartupService);

  readonly #coordination = inject(BrowserAuthCoordinationService);

  readonly #restriction = inject(BrowserRevocationRestriction);

  readonly #state = inject(AuthStateService);

  readonly #logout = inject(ProductionLogoutWorkflowService);

  async retry(): Promise<DedicatedRecoveryResult> {
    try {
      if (this.#logout.hasRetainedCommitment()) {
        return this.finishLogout(await this.#logout.retryCommitted());
      }

      const generation = this.#state.getGeneration();

      const discovery = await this.#startup.inspectLogoutRecovery();

      if (!this.#state.isCurrentGeneration(generation)) {
        return 'STATE_CHANGED';
      }

      switch (discovery.kind) {
        case 'BUSY':
          return 'BUSY';

        case 'SUPERSEDED':
          return 'STATE_CHANGED';

        case 'PREPARATION_ABANDONABLE':
        case 'PREPARATION_NOT_RECORDED':
        case 'PREPARATION_CANCELLED': {
          const result = await this.#coordination.cancelCoordinatedLogoutPreparation(
            discovery.requestId,
          );

          if (!this.#state.isCurrentGeneration(generation)) {
            return 'STATE_CHANGED';
          }

          if (result.kind === 'BUSY') {
            return 'BUSY';
          }

          if (
            result.kind !== 'COMPLETED' ||
            result.value.kind !== 'CANCELLATION_CONFIRMED' ||
            result.value.requestId !== discovery.requestId
          ) {
            return 'UNCONFIRMED';
          }

          return this.refreshReadiness();
        }


        case 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED': {
          const anonymous = (): boolean =>
            this.#state.status() === 'ANONYMOUS' &&
            this.#state.account() === null &&
            this.#state.getSessionLifecycleId() === null &&
            this.#state.getServerSessionId() === null &&
            this.#state.getAccessToken() === null &&
            this.#state.getAccessTokenForLogout() === null;

          if (
            !anonymous() ||
            discovery.contextRevision !== discovery.originalRevision ||
            typeof discovery.originalRevision !== 'string' ||
            discovery.originalRevision.length > 19 ||
            !/^[1-9][0-9]*$/.test(discovery.originalRevision) ||
            BigInt(discovery.originalRevision) >= 9223372036854775807n
          ) {
            return 'UNCONFIRMED';
          }

          const expectedRevision =
            (BigInt(discovery.originalRevision) + 1n).toString();

          const resolved =
            await this.#coordination.resolveExpiredCoordinatedLogout(
              this.#state,
              discovery.operationId,
              discovery.originalRevision,
            );

          if (!this.#state.isCurrentGeneration(generation)) {
            return 'STATE_CHANGED';
          }

          if (resolved.kind === 'BUSY') {
            return 'BUSY';
          }

          if (
            resolved.kind === 'COMPLETED' &&
            resolved.value.kind === 'SUPERSEDED'
          ) {
            return 'STATE_CHANGED';
          }

          if (
            !anonymous() ||
            resolved.kind !== 'COMPLETED' ||
            resolved.value.kind !== 'RESOLVED_EXPIRED_ANONYMOUS_CONTEXT' ||
            resolved.value.operationId !== discovery.operationId ||
            resolved.value.originalRevision !== discovery.originalRevision ||
            resolved.value.contextRevision !== expectedRevision
          ) {
            return 'UNCONFIRMED';
          }

          // Never establish a new session here.
          // Fresh readiness must independently confirm that
          // no other authentication restriction remains.
          return this.refreshReadiness();
        }

        case 'PENDING':
          if (this.#state.status() === 'ANONYMOUS') {
            if (
              this.#state.account() !== null ||
              this.#state.getSessionLifecycleId() !== null ||
              this.#state.getServerSessionId() !== null ||
              this.#state.getAccessToken() !== null ||
              this.#state.getAccessTokenForLogout() !== null
            ) {
              return 'UNCONFIRMED';
            }

            const recovered =
              await this.#coordination.recoverReloadedCoordinatedLogout(
                this.#state,
                discovery.operationId,
                discovery.originalRevision,
              );

            if (!this.#state.isCurrentGeneration(generation)) {
              return 'STATE_CHANGED';
            }

            if (recovered.kind === 'BUSY') {
              return 'BUSY';
            }

            if (
              recovered.kind !== 'COMPLETED' ||
              recovered.value.kind !== 'ACKNOWLEDGED_ANONYMOUS_CONTEXT' ||
              recovered.value.operationId !== discovery.operationId ||
              recovered.value.originalRevision !== discovery.originalRevision
            ) {
              return 'UNCONFIRMED';
            }

            return this.refreshReadiness();
          }

          if (this.#state.status() !== 'AUTHENTICATED') {
            return 'UNCONFIRMED';
          }

          return this.finishLogout(
            await this.#logout.recoverDiscovered(
              discovery.kind,
              discovery.operationId,
              discovery.originalRevision,
            ),
          );

        case 'LOGOUT_COMMITTED':
          if (this.#state.status() === 'AUTHENTICATED') {
            return this.finishLogout(
              await this.#logout.recoverDiscovered(
                discovery.kind,
                discovery.operationId,
                discovery.originalRevision,
              ),
            );
          }

          if (
            this.#state.status() !== 'ANONYMOUS' ||
            this.#state.getSessionLifecycleId() !== null ||
            this.#state.getServerSessionId() !== null ||
            this.#state.getAccessToken() !== null ||
            this.#state.getAccessTokenForLogout() !== null
          ) {
            return 'UNCONFIRMED';
          }

          const ack = await this.#coordination.acknowledgeReloadedCoordinatedLogout(
            this.#state,
            discovery.operationId,
            discovery.originalRevision,
          );

          if (!this.#state.isCurrentGeneration(generation)) {
            return 'STATE_CHANGED';
          }

          if (ack.kind === 'BUSY') {
            return 'BUSY';
          }

          if (
            ack.kind !== 'COMPLETED' ||
            ack.value.kind !== 'ACKNOWLEDGED_ANONYMOUS_CONTEXT' ||
            ack.value.operationId !== discovery.operationId ||
            ack.value.originalRevision !== discovery.originalRevision
          ) {
            return 'UNCONFIRMED';
          }

          return this.refreshReadiness();

        case 'NOT_APPLICABLE':
          if (this.#restriction.required()) {
            // Missing local logout metadata is not
            // confirmation. Only exact reconciliation
            // of an original attempted session is allowed.
            const attempted = await this.#logout.reconcileAttempted();

            if (attempted.kind !== 'REVOCATION_UNCONFIRMED') {
              return this.finishLogout(attempted);
            }

            if (!this.#state.isCurrentGeneration(generation)) {
              return 'STATE_CHANGED';
            }

            // No confirmed attempted-session reconciliation.
            // A fresh read-only inspection may resolve its own
            // startup fence, but cannot release another owner.
            return this.refreshReadiness();
          }

          // A resolved startup-only inspection fence is
          // not a server-side logout acknowledgement.
          return this.refreshReadiness();

        default:
          return 'UNCONFIRMED';
      }
    } catch {
      return 'UNCONFIRMED';
    }
  }

  private async finishLogout(result: LogoutWorkflowResult): Promise<DedicatedRecoveryResult> {
    switch (result.kind) {
      case 'LOGGED_OUT':
        return this.refreshReadiness();

      case 'BUSY':
        return 'BUSY';

      case 'SUPERSEDED':
        return 'STATE_CHANGED';

      default:
        return 'UNCONFIRMED';
    }
  }

  private async refreshReadiness(): Promise<DedicatedRecoveryResult> {
    const generation = this.#state.getGeneration();

    const readiness = await this.#startup.reinspect();

    if (!this.#state.isCurrentGeneration(generation)) {
      return 'STATE_CHANGED';
    }

    if (this.#restriction.required() || this.#startup.result() !== readiness) {
      return 'UNCONFIRMED';
    }

    switch (readiness) {
      case 'CONTEXT_REQUIRED':
      case 'CONTEXT_CONFIRMATION_REQUIRED':
      case 'CONTEXT_AVAILABLE':
      case 'RESTORATION_REQUIRED':
        return 'RECOVERED';

      default:
        return 'UNCONFIRMED';
    }
  }
}
