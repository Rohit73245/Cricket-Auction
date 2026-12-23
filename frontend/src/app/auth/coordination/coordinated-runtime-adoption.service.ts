import { Injectable, inject } from '@angular/core';

import {
  BrowserAuthRuntimeService,
} from './browser-auth-runtime.service';

import {
  CoordinatedAdoptionOutcomeService,
} from './coordinated-adoption-outcome.service';

import type {
  BrowserAuthLockResult,
} from './browser-auth-lock';

import type {
  BrowserGoogleExecutionResult,
  BrowserSessionExecutionResult,
  LockHeldSessionAdoption,
} from './browser-session-execution';

import {
  CoordinatedSessionAdoptionService,
  type SessionAdoptionTarget,
  type RefreshExecutionIdentity,
  type RecoveryAdoptionIdentity,
} from './coordinated-session-adoption.service';

type ExecutionResult<
  T extends BrowserGoogleExecutionResult =
    BrowserSessionExecutionResult,
> = BrowserAuthLockResult<T>;

const UNAVAILABLE = Object.freeze({
  kind: 'UNAVAILABLE' as const,
});

/**
 * Internal runtime-bound adoption boundary.
 *
 * Runtime notifications invalidate authorization only.
 * They never establish authentication or authorize
 * credential replay.
 */
@Injectable({ providedIn: 'root' })
export class CoordinatedRuntimeAdoptionService {
  readonly #runtime = inject(BrowserAuthRuntimeService);

  readonly #outcome = inject(
    CoordinatedAdoptionOutcomeService,
  );

  readonly #adoption = inject(
    CoordinatedSessionAdoptionService,
  );

  async execute<
    T extends BrowserGoogleExecutionResult =
      BrowserSessionExecutionResult,
  >(
    target: SessionAdoptionTarget,
    operation: (
      guardedAdoption: LockHeldSessionAdoption,
      eligibility: () => boolean,
    ) => Promise<ExecutionResult<T>>,
    refreshIdentity?: RefreshExecutionIdentity,
  ): Promise<ExecutionResult<T>> {
    let revision: bigint;

    try {
      if (this.#runtime.initialize().kind !== 'AVAILABLE') {
        return UNAVAILABLE;
      }

      revision = this.#runtime.invalidationRevision();

      if (!this.#runtime.isCurrent(revision)) {
        return UNAVAILABLE;
      }
    } catch {
      return UNAVAILABLE;
    }

    const current = (): boolean =>
      this.#runtime.isCurrent(revision);

    let expected: SessionAdoptionTarget;
    let identity: RefreshExecutionIdentity | undefined;

    try {
      expected = Object.freeze({
        generation: target.generation,
        lifecycleId: target.lifecycleId,
        mode: target.mode,
      });

      if (expected.mode === 'REFRESH') {
        if (refreshIdentity === undefined) {
          return UNAVAILABLE;
        }

        identity = Object.freeze({
          userId: refreshIdentity.userId,
          sessionId: refreshIdentity.sessionId,
          signedEvidence: refreshIdentity.signedEvidence,
        });
      } else if (
        expected.mode !== 'ESTABLISH' ||
        refreshIdentity !== undefined
      ) {
        return UNAVAILABLE;
      }

      const permitted = identity === undefined
        ? this.#adoption.canExecute(expected, current)
        : this.#adoption.canExecuteRefresh(
            expected, current, identity,
          );

      if (!permitted || !current()) {
        return UNAVAILABLE;
      }
    } catch {
      return UNAVAILABLE;
    }

    let adoption: LockHeldSessionAdoption;

    try {
      adoption = this.#adoption.createAdoption(expected);
    } catch {
      return UNAVAILABLE;
    }

    const eligibility = (): boolean => {
      try {
        return current() &&
          (
            identity === undefined
              ? this.#adoption.canExecute(expected, current)
              : this.#adoption.canExecuteRefresh(
                  expected, current, identity,
                )
          ) &&
          current();
      } catch {
        return false;
      }
    };

    return this.#outcome.execute(
      adoption,
      guardedAdoption => {
        if (!eligibility()) {
          return Promise.resolve(UNAVAILABLE);
        }

        return operation(guardedAdoption, eligibility);
      },
      current,
    );
  }


  /**
   * Runtime-bound recovery adoption.
   * No ownership release or ordinary authentication fallback.
   */
  async executeRecovery(
    target: SessionAdoptionTarget,
    identity: RecoveryAdoptionIdentity,
    operation: (
      adoption: LockHeldSessionAdoption,
      eligibility: () => boolean,
    ) => Promise<ExecutionResult<BrowserSessionExecutionResult>>,
  ): Promise<ExecutionResult<BrowserSessionExecutionResult>> {
    let revision: bigint;
    let expected: SessionAdoptionTarget;
    let predecessor: RecoveryAdoptionIdentity;

    try {
      if (this.#runtime.initialize().kind !== 'AVAILABLE') {
        return UNAVAILABLE;
      }

      revision = this.#runtime.invalidationRevision();

      expected = Object.freeze({
        generation: target.generation,
        lifecycleId: target.lifecycleId,
        mode: target.mode,
      });

      predecessor = Object.freeze({
        operationId: identity.operationId,
        originalRevision: identity.originalRevision,
        userId: identity.userId,
        sessionId: identity.sessionId,
      });

      if (
        expected.mode !== 'ESTABLISH' ||
        expected.lifecycleId !== null ||
        !this.#runtime.isCurrent(revision)
      ) {
        return UNAVAILABLE;
      }
    } catch {
      return UNAVAILABLE;
    }

    const current = (): boolean =>
      this.#runtime.isCurrent(revision);

    const eligibility = (): boolean => {
      try {
        return current() &&
          this.#adoption.canExecuteRecovery(
            expected, predecessor, current,
          ) &&
          current();
      } catch {
        return false;
      }
    };

    if (!eligibility()) {
      return UNAVAILABLE;
    }

    let adoption: LockHeldSessionAdoption;

    try {
      adoption = this.#adoption.createRecoveryAdoption(
        expected, predecessor,
      );
    } catch {
      return UNAVAILABLE;
    }

    return this.#outcome.execute(
      adoption,
      guardedAdoption => {
        if (!eligibility()) {
          return Promise.resolve(UNAVAILABLE);
        }

        return operation(guardedAdoption, eligibility);
      },
      current,
    );
  }
}
