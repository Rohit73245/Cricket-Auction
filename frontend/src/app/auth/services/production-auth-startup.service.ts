import { Injectable, inject, signal } from '@angular/core';

import type { AuthStartupStatus } from './auth-startup.service';

import { AuthSessionService, type SessionOperationResult } from './auth-session.service';

import { AuthStateService } from '../state/auth-state.service';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

import {
  CoordinatedAuthStartupService,
  type CoordinatedStartupOutcome,
} from '../coordination/coordinated-auth-startup.service';

const UNAVAILABLE: SessionOperationResult = Object.freeze({
  kind: 'UNAVAILABLE',
});

const ANONYMOUS: SessionOperationResult = Object.freeze({
  kind: 'ANONYMOUS',
});

const AUTHENTICATED: SessionOperationResult = Object.freeze({
  kind: 'AUTHENTICATED',
});

const SUPERSEDED: SessionOperationResult = Object.freeze({
  kind: 'SUPERSEDED',
});

/**
 * Production application startup routing.
 *
 * Public rendering remains non-blocking.
 * Startup inspection is not authentication authority.
 * Restoration is delegated exclusively to the verified
 * coordinated execution and session-adoption boundary.
 *
 * No legacy restoration, automatic mutation replay,
 * credential reconstruction or session clearing.
 */
@Injectable({ providedIn: 'root' })
export class ProductionAuthStartupService {
  readonly #startup = inject(CoordinatedAuthStartupService);

  readonly #coordination = inject(BrowserAuthCoordinationService);

  readonly #restriction = inject(BrowserRevocationRestriction);

  readonly #session = inject(AuthSessionService);
  readonly #state = inject(AuthStateService);

  readonly #status = signal<AuthStartupStatus>('NOT_STARTED');

  readonly status = this.#status.asReadonly();

  readonly #result = signal<SessionOperationResult | null>(null);

  readonly result = this.#result.asReadonly();

  #operation: Promise<SessionOperationResult> | null = null;

  initialize(): Promise<SessionOperationResult> {
    if (this.#operation !== null) {
      return this.#operation;
    }

    this.#status.set('RUNNING');

    // Must be invoked synchronously: the underlying
    // coordinated startup establishes its restriction
    // before runtime inspection.
    let inspection: Promise<CoordinatedStartupOutcome>;

    try {
      inspection = this.#startup.initialize().catch((): CoordinatedStartupOutcome => 'UNCONFIRMED');
    } catch {
      inspection = Promise.resolve('UNCONFIRMED');
    }

    const operation = Promise.resolve()
      .then(async (): Promise<SessionOperationResult> => {
        const outcome = await this.#session.runExclusiveSessionOperation(() =>
          this.route(inspection),
        );

        return outcome.kind === 'COMPLETED' ? outcome.value : UNAVAILABLE;
      })
      .catch(() => UNAVAILABLE)
      .then((outcome) => {
        this.#result.set(outcome);
        this.#status.set('COMPLETED');
        return outcome;
      });

    this.#operation = operation;

    return operation;
  }

  start(): void {
    void this.initialize();
  }

  private async route(
    inspection: Promise<CoordinatedStartupOutcome>,
  ): Promise<SessionOperationResult> {
    // Never restart or replace an already established
    // application state during initial startup.
    if (this.#state.status() !== 'UNINITIALIZED') {
      await inspection;
      return SUPERSEDED;
    }

    const generation = this.#state.beginRestoration();

    const current = (): boolean =>
      this.#state.isCurrentGeneration(generation) &&
      this.#state.status() === 'RESTORING' &&
      this.#state.getSessionLifecycleId() === null;

    const finish = (result: SessionOperationResult): SessionOperationResult => {
      if (!current()) {
        return SUPERSEDED;
      }

      // Finish only the original credential-free
      // restoration generation. This is not evidence
      // that a server session was revoked.
      return this.#state.finishAsAnonymous(generation) ? result : SUPERSEDED;
    };

    try {
      const readiness = await inspection;

      if (!current()) {
        return SUPERSEDED;
      }

      if (this.#restriction.required() || this.#startup.result() !== readiness) {
        return finish(UNAVAILABLE);
      }

      switch (readiness) {
        case 'CONTEXT_REQUIRED':
        case 'CONTEXT_CONFIRMATION_REQUIRED':
        case 'CONTEXT_AVAILABLE':
          // Context initialization belongs to an
          // explicit authentication workflow.
          return finish(ANONYMOUS);

        case 'RESTORATION_REQUIRED':
          break;

        default:
          return finish(UNAVAILABLE);
      }

      // Readiness is a routing hint, never permission
      // to adopt credentials. The existing execution
      // repeats authoritative lock-held validation.
      const result = await this.#coordination.executeRestore({
        generation,
        lifecycleId: null,
        mode: 'ESTABLISH',
      });

      if (result.kind === 'COMPLETED' && result.value.kind === 'SESSION_FINALIZED') {
        const evidence = result.value.session;

        // Do not report authentication unless the
        // exact coordinated result was already adopted.
        if (
          !this.#restriction.required() &&
          this.#state.status() === 'AUTHENTICATED' &&
          this.#state.getGeneration() === generation + 1 &&
          this.#state.getSessionLifecycleId() === generation + 1 &&
          this.#state.account()?.id === evidence.userId &&
          this.#state.getServerSessionId() === evidence.sessionId
        ) {
          return AUTHENTICATED;
        }
      }

      if (current()) {
        return finish(UNAVAILABLE);
      }

      // An adopted but unconfirmed or superseding
      // session remains owned by its existing state
      // and adoption-outcome restriction.
      return SUPERSEDED;
    } catch {
      return current() ? finish(UNAVAILABLE) : SUPERSEDED;
    }
  }
}
