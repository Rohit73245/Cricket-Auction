import { computed, inject, Injectable, signal } from '@angular/core';

import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { AuthStateService } from '../state/auth-state.service';
import { AuthSessionService } from './auth-session.service';

import { SessionValidationRestrictionService } from './session-validation-restriction.service';

import { SessionReconciliationService } from './session-reconciliation.service';

export type RestrictedSessionRecoveryResult =
  'RECOVERED' | 'PRESERVED' | 'NOT_REQUIRED' | 'BUSY' | 'STATE_CHANGED' | 'UNCONFIRMED';

interface ExactRestrictedSession {
  readonly generation: number;
  readonly lifecycleId: number;
  readonly userId: string;
  readonly sessionId: string;
}

/**
 * Explicit production recovery of lifecycle-specific
 * session validation restrictions.
 *
 * Read-only validation and authoritative revoked-session
 * reconciliation remain separate user actions.
 *
 * No generic HTTP error authorizes local clearing.
 */
@Injectable({ providedIn: 'root' })
export class ProductionRestrictedSessionRecoveryService {
  readonly #enabled = inject(PRODUCTION_COORDINATED_AUTH);
  readonly #state = inject(AuthStateService);
  readonly #session = inject(AuthSessionService);

  readonly #restriction = inject(SessionValidationRestrictionService);

  readonly #validation = inject(SessionReconciliationService);
  readonly #coordination = inject(BrowserAuthCoordinationService);
  readonly #startup = inject(CoordinatedAuthStartupService);

  readonly #running = signal(false);
  readonly running = this.#running.asReadonly();

  readonly required = computed(
    () =>
      this.#enabled &&
      this.#state.status() === 'AUTHENTICATED' &&
      this.#restriction.isRestricted(this.#state.getSessionLifecycleId()),
  );

  private capture(): ExactRestrictedSession | null {
    if (!this.required()) {
      return null;
    }

    const userId = this.#state.account()?.id;
    const sessionId = this.#state.getServerSessionId();
    const lifecycleId = this.#state.getSessionLifecycleId();

    if (
      typeof userId !== 'string' ||
      userId.length === 0 ||
      sessionId === null ||
      lifecycleId === null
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

  private current(target: ExactRestrictedSession): boolean {
    return (
      this.#state.status() === 'AUTHENTICATED' &&
      this.#state.isCurrentGeneration(target.generation) &&
      this.#state.getSessionLifecycleId() === target.lifecycleId &&
      this.#state.account()?.id === target.userId &&
      this.#state.getServerSessionId() === target.sessionId
    );
  }

  private async run(
    action: (target: ExactRestrictedSession) => Promise<RestrictedSessionRecoveryResult>,
  ): Promise<RestrictedSessionRecoveryResult> {
    if (this.#running()) {
      return 'BUSY';
    }

    if (!this.required()) {
      return 'NOT_REQUIRED';
    }

    const target = this.capture();

    if (target === null) {
      return 'UNCONFIRMED';
    }

    this.#running.set(true);

    try {
      const result = await this.#session.runExclusiveSessionOperation(
        async (): Promise<RestrictedSessionRecoveryResult> => {
          if (!this.current(target)) {
            return 'STATE_CHANGED';
          }

          if (!this.required()) {
            return 'NOT_REQUIRED';
          }

          return action(target);
        },
      );

      return result.kind === 'BUSY' ? 'BUSY' : result.value;
    } catch {
      return 'UNCONFIRMED';
    } finally {
      this.#running.set(false);
    }
  }

  /**
   * Read-only validation. This cannot authorize revocation
   * reconciliation or release an unresolved-reset barrier.
   */
  retryValidation(): Promise<RestrictedSessionRecoveryResult> {
    return this.run(async (target) => {
      const result = await this.#validation.reconcileCurrentSession();

      if (!this.current(target)) {
        return 'STATE_CHANGED';
      }

      return result === 'PRESERVED' && !this.required() ? 'PRESERVED' : 'UNCONFIRMED';
    });
  }

  /**
   * Explicit separate request to reconcile an already
   * revoked session. Backend authority and the established
   * lock-held Task 4 policy remain mandatory.
   */
  reconcileRevokedSession(): Promise<RestrictedSessionRecoveryResult> {
    return this.run(async (target) => {
      if (this.#state.getAccessToken() === null) {
        return 'UNCONFIRMED';
      }

      const result = await this.#coordination.reconcileCoordinatedRevokedSession(
        this.#state,
        target.sessionId,
      );

      if (!this.current(target)) {
        return 'STATE_CHANGED';
      }

      if (result.kind === 'BUSY') {
        return 'BUSY';
      }

      if (
        result.kind !== 'COMPLETED' ||
        result.value.kind !== 'REVOCATION_RECONCILED' ||
        result.value.sessionId !== target.sessionId
      ) {
        return 'UNCONFIRMED';
      }

      const final = await this.#coordination.finalizeReconciledRevokedSession(
        this.#state,
        target.sessionId,
        result.value.originalRevision,
      );

      if (final.kind === 'BUSY') {
        return 'BUSY';
      }

      if (
        final.kind !== 'COMPLETED' ||
        final.value.kind !== 'LOGGED_OUT' ||
        final.value.sessionId !== target.sessionId ||
        this.#state.status() !== 'ANONYMOUS' ||
        this.#state.getGeneration() !== target.generation + 1 ||
        this.#state.getSessionLifecycleId() !== null ||
        this.#state.getServerSessionId() !== null ||
        this.#state.getAccessTokenForLogout() !== null
      ) {
        return this.current(target) ? 'UNCONFIRMED' : 'STATE_CHANGED';
      }

      // Only the original lifecycle has ended.
      // Discard obsolete validation metadata using its own
      // approved policy, not a blanket restriction reset.
      this.#restriction.discardObsolete(null);

      const generation = this.#state.getGeneration();

      // Readiness is re-inspected, never reconstructed from
      // the successful local finalization.
      await this.#startup.reinspect();

      if (!this.#state.isCurrentGeneration(generation) || this.#state.status() !== 'ANONYMOUS') {
        return 'STATE_CHANGED';
      }

      return 'RECOVERED';
    });
  }
}
