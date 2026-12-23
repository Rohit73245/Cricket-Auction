import { Injectable, Injector, inject } from '@angular/core';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import { AuthStateService } from '../state/auth-state.service';
import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';
import { AuthRecoveryService } from './auth-recovery.service';

import type { LogoutWorkflowKind, LogoutWorkflowResult } from './auth-logout.service';

interface LogoutIdentity {
  readonly generation: number;
  readonly lifecycleId: number;
  readonly userId: string;
  readonly sessionId: string;
}

interface CommittedLogout {
  readonly identity: LogoutIdentity;
  readonly operationId: string;
  readonly originalRevision: string;
  readonly acknowledged: boolean;
}

function outcome(kind: LogoutWorkflowKind): LogoutWorkflowResult {
  return Object.freeze({ kind });
}

/**
 * Production logout routing within the existing application
 * session-operation exclusion boundary.
 *
 * No credential persistence, legacy mutation fallback,
 * direct local state clearing or mutation replay.
 */
@Injectable({ providedIn: 'root' })
export class ProductionLogoutWorkflowService {
  readonly #coordination = inject(BrowserAuthCoordinationService);

  readonly #restriction = inject(BrowserRevocationRestriction);

  readonly #state = inject(AuthStateService);
  readonly #injector = inject(Injector);

  #attempted: LogoutIdentity | null = null;

  #committed: CommittedLogout | null = null;

  #running = false;

  private captureIdentity(): LogoutIdentity | null {
    const userId = this.#state.account()?.id;

    const sessionId = this.#state.getServerSessionId();

    const lifecycleId = this.#state.getSessionLifecycleId();

    if (
      this.#state.status() !== 'AUTHENTICATED' ||
      typeof userId !== 'string' ||
      userId.length === 0 ||
      sessionId === null ||
      lifecycleId === null ||
      this.#state.getAccessTokenForLogout() === null
    ) {
      return null;
    }

    return Object.freeze({
      generation: this.#state.getGeneration(),
      lifecycleId,
      userId,
      sessionId,
    });
  }

  private current(identity: LogoutIdentity): boolean {
    return (
      this.#state.status() === 'AUTHENTICATED' &&
      this.#state.isCurrentGeneration(identity.generation) &&
      this.#state.getSessionLifecycleId() === identity.lifecycleId &&
      this.#state.getServerSessionId() === identity.sessionId &&
      this.#state.account()?.id === identity.userId
    );
  }

  private same(first: LogoutIdentity, second: LogoutIdentity): boolean {
    return (
      first.generation === second.generation &&
      first.lifecycleId === second.lifecycleId &&
      first.userId === second.userId &&
      first.sessionId === second.sessionId
    );
  }

  private uncertain(identity: LogoutIdentity): LogoutWorkflowResult {
    return outcome(this.current(identity) ? 'REVOCATION_UNCONFIRMED' : 'SUPERSEDED');
  }

  async run(): Promise<LogoutWorkflowResult> {
    if (this.#running) {
      return outcome('BUSY');
    }

    const identity = this.captureIdentity();

    if (identity === null || this.#restriction.required()) {
      return outcome('REVOCATION_UNCONFIRMED');
    }

    if (this.#attempted !== null && this.same(this.#attempted, identity)) {
      // Uncertain execution must use explicit recovery,
      // not another logout operation.
      return outcome('REVOCATION_UNCONFIRMED');
    }

    this.#running = true;
    this.#attempted = identity;
    this.#committed = null;

    try {
      const result = await this.#coordination.executeCoordinatedLogout(this.#state);

      if (!this.current(identity)) {
        return outcome('SUPERSEDED');
      }

      if (result.kind === 'BUSY') {
        // Lock contention did not execute a mutation.
        this.#attempted = null;
        return outcome('BUSY');
      }

      if (result.kind !== 'COMPLETED' || result.value.kind !== 'LOGOUT_COMMITTED') {
        return this.uncertain(identity);
      }

      const committed = Object.freeze({
        identity,
        operationId: result.value.operationId,
        originalRevision: result.value.originalRevision,
        acknowledged: false,
      });

      this.#committed = committed;

      const finished = await this.finishCommitted(committed);
      if (finished.kind !== 'LOGGED_OUT') {
        return finished;
      }

      return await this.refreshReadinessAfterLogout(identity);
    } catch {
      return this.uncertain(identity);
    } finally {
      this.#running = false;
    }
  }

  /**
   * Explicit retry only for the original retained commitment.
   * This never repeats logout execution.
   */
  async retryCommitted(): Promise<LogoutWorkflowResult> {
    if (this.#running) {
      return outcome('BUSY');
    }

    const committed = this.#committed;

    if (committed === null) {
      return outcome('REVOCATION_UNCONFIRMED');
    }

    if (!this.current(committed.identity)) {
      return outcome('SUPERSEDED');
    }

    this.#running = true;

    try {
      return await this.finishCommitted(committed);
    } catch {
      return this.uncertain(committed.identity);
    } finally {
      this.#running = false;
    }
  }

  /**
   * Explicit recovery routing following fresh authoritative
   * discovery. Discovery alone cannot authorize clearing.
   */
  async recoverDiscovered(
    kind: 'PENDING' | 'LOGOUT_COMMITTED',
    operationId: string,
    originalRevision: string,
  ): Promise<LogoutWorkflowResult> {
    if (this.#running) {
      return outcome('BUSY');
    }

    const identity = this.captureIdentity();

    if (identity === null) {
      return outcome('REVOCATION_UNCONFIRMED');
    }

    this.#running = true;

    try {
      if (kind === 'PENDING') {
        const result = await this.#coordination.resumeCoordinatedLogout(
          this.#state,
          operationId,
          originalRevision,
        );

        if (!this.current(identity)) {
          return outcome('SUPERSEDED');
        }

        if (result.kind === 'BUSY') {
          return outcome('BUSY');
        }

        if (
          result.kind !== 'COMPLETED' ||
          result.value.kind !== 'LOGOUT_COMMITTED' ||
          result.value.operationId !== operationId ||
          result.value.originalRevision !== originalRevision
        ) {
          return this.uncertain(identity);
        }
      }

      // The lower-level acknowledgement independently
      // requires the original exact in-memory session target.
      const committed = Object.freeze({
        identity,
        operationId,
        originalRevision,
        acknowledged: false,
      });

      this.#committed = committed;

      return await this.finishCommitted(committed);
    } catch {
      return this.uncertain(identity);
    } finally {
      this.#running = false;
    }
  }

  /**
   * Reconciliation of the original attempted session only.
   * Requires normal unexpired signed access evidence.
   */
  async reconcileAttempted(): Promise<LogoutWorkflowResult> {
    if (this.#running) {
      return outcome('BUSY');
    }

    const identity = this.#attempted;

    if (identity === null || !this.current(identity) || this.#state.getAccessToken() === null) {
      return outcome('REVOCATION_UNCONFIRMED');
    }

    this.#running = true;

    try {
      const result = await this.#coordination.reconcileCoordinatedRevokedSession(
        this.#state,
        identity.sessionId,
      );

      if (!this.current(identity)) {
        return outcome('SUPERSEDED');
      }

      if (result.kind === 'BUSY') {
        return outcome('BUSY');
      }

      if (
        result.kind !== 'COMPLETED' ||
        result.value.kind !== 'REVOCATION_RECONCILED' ||
        result.value.sessionId !== identity.sessionId
      ) {
        return this.uncertain(identity);
      }

      const final = await this.#coordination.finalizeReconciledRevokedSession(
        this.#state,
        identity.sessionId,
        result.value.originalRevision,
      );

      if (
        final.kind === 'COMPLETED' &&
        final.value.kind === 'LOGGED_OUT' &&
        final.value.sessionId === identity.sessionId &&
        this.#state.status() === 'ANONYMOUS' &&
        this.#state.getGeneration() === identity.generation + 1 &&
        this.#state.getSessionLifecycleId() === null
      ) {
        this.#attempted = null;
        this.#committed = null;

        return outcome('LOGGED_OUT');
      }

      return this.uncertain(identity);
    } catch {
      return this.uncertain(identity);
    } finally {
      this.#running = false;
    }
  }

  /**
   * Inspect only the invalidated startup fence following
   * exact acknowledged local logout finalization.
   *
   * The lower-level browser lock has been released.
   * Application session-operation exclusion remains held.
   * No authentication or recovery ownership is released here.
   */
  private async refreshReadinessAfterLogout(
    identity: LogoutIdentity,
  ): Promise<LogoutWorkflowResult> {
    const stillAnonymous = (): boolean =>
      this.#state.status() === 'ANONYMOUS' &&
      this.#state.getGeneration() === identity.generation + 1 &&
      this.#state.getSessionLifecycleId() === null &&
      this.#state.getServerSessionId() === null &&
      this.#state.account() === null &&
      this.#state.getAccessTokenForLogout() === null;

    if (!stillAnonymous()) {
      return outcome('SUPERSEDED');
    }

    try {
      if (
        this.#restriction.canInspectInvalidatedStartup() &&
        !this.#injector.get(AuthRecoveryService)
          .hasIndependentRecoveryRestriction()
      ) {
        await this.#injector.get(CoordinatedAuthStartupService)
          .reinspect();
      }
    } catch {
      // Unsuccessful inspection must not reverse confirmed
      // logout or release existing recovery restrictions.
    }

    return stillAnonymous()
      ? outcome('LOGGED_OUT')
      : outcome('SUPERSEDED');
  }

  hasRetainedCommitment(): boolean {
    return this.#committed !== null && this.current(this.#committed.identity);
  }

  private async finishCommitted(original: CommittedLogout): Promise<LogoutWorkflowResult> {
    let committed = original;

    const identity = committed.identity;

    if (this.#committed !== committed || !this.current(identity)) {
      return outcome('SUPERSEDED');
    }

    if (!committed.acknowledged) {
      const ack = await this.#coordination.acknowledgeCoordinatedLogout(
        this.#state,
        committed.operationId,
        committed.originalRevision,
      );

      if (!this.current(identity)) {
        return outcome('SUPERSEDED');
      }

      if (ack.kind === 'BUSY') {
        return outcome('BUSY');
      }

      if (
        ack.kind !== 'COMPLETED' ||
        ack.value.kind !== 'LOGOUT_ACKNOWLEDGED' ||
        ack.value.operationId !== committed.operationId ||
        ack.value.originalRevision !== committed.originalRevision
      ) {
        return this.uncertain(identity);
      }

      committed = Object.freeze({
        ...committed,
        acknowledged: true,
      });

      this.#committed = committed;
    }

    const final = await this.#coordination.finalizeAcknowledgedLogout(
      this.#state,
      committed.operationId,
      committed.originalRevision,
    );

    if (final.kind === 'BUSY') {
      return outcome('BUSY');
    }

    if (
      final.kind === 'COMPLETED' &&
      final.value.kind === 'LOGGED_OUT' &&
      final.value.sessionId === identity.sessionId &&
      this.#state.status() === 'ANONYMOUS' &&
      this.#state.getGeneration() === identity.generation + 1 &&
      this.#state.getSessionLifecycleId() === null &&
      this.#state.getAccessTokenForLogout() === null
    ) {
      this.#committed = null;
      this.#attempted = null;

      return outcome('LOGGED_OUT');
    }

    return this.uncertain(identity);
  }
}
