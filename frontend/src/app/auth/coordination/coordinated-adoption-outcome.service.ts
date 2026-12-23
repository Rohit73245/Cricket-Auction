import { Injectable, inject } from '@angular/core';

import { AuthStateService } from '../state/auth-state.service';
import {
  SessionValidationRestrictionService,
} from '../services/session-validation-restriction.service';

import type {
  BrowserAuthLockResult,
} from './browser-auth-lock';

import type {
  BrowserGoogleExecutionResult,
  BrowserSessionExecutionResult,
  FinalizedSessionEvidence,
  LockHeldSessionAdoption,
} from './browser-session-execution';

type ExecutionResult<
  T extends BrowserGoogleExecutionResult =
    BrowserSessionExecutionResult,
> = BrowserAuthLockResult<T>;

interface AdoptionReceipt {
  readonly generation: number;
  readonly lifecycleId: number;
  readonly evidence: FinalizedSessionEvidence;
}

/**
 * Restricts an adopted local session if the surrounding
 * coordinated execution cannot be confirmed.
 *
 * Never revokes server sessions, retries authentication,
 * persists credentials or restricts a newer lifecycle.
 */
@Injectable({ providedIn: 'root' })
export class CoordinatedAdoptionOutcomeService {
  readonly #state = inject(AuthStateService);

  readonly #restriction = inject(
    SessionValidationRestrictionService,
  );

  async execute<
    T extends BrowserGoogleExecutionResult =
      BrowserSessionExecutionResult,
  >(
    adoption: LockHeldSessionAdoption,
    operation: (
      guardedAdoption: LockHeldSessionAdoption,
    ) => Promise<ExecutionResult<T>>,
    runtimeCurrent: () => boolean = () => true,
  ): Promise<ExecutionResult<T>> {
    let receipt: AdoptionReceipt | null = null;
    let invoked = false;
    let active = true;

    const runtimeValid = (): boolean => {
      try {
        return runtimeCurrent() === true;
      } catch {
        return false;
      }
    };

    if (!runtimeValid()) {
      return Object.freeze({
        kind: 'UNAVAILABLE' as const,
      });
    }

    const guardedAdoption: LockHeldSessionAdoption =
      async (evidence, isCurrent) => {
        if (
          !active ||
          invoked ||
          !runtimeValid() ||
          !isCurrent()
        ) {
          return false;
        }

        invoked = true;

        const current = (): boolean =>
          active &&
          runtimeValid() &&
          isCurrent();

        const recordAdoption = (): void => {
          if (receipt !== null) {
            return;
          }

          const lifecycleId =
            this.#state.getSessionLifecycleId();

          if (
            lifecycleId === null ||
            this.#state.status() !== 'AUTHENTICATED'
          ) {
            return;
          }

          receipt = Object.freeze({
            generation: this.#state.getGeneration(),
            lifecycleId,
            evidence,
          });

          // A late mutation must not remain unrestricted.
          if (!active || !runtimeValid()) {
            this.#restriction.restrict(
              lifecycleId,
              this.#state.getSessionLifecycleId(),
            );
          }
        };

        const adopted = await adoption(
          evidence,
          current,
          recordAdoption,
        );

        return (
          adopted === true &&
          receipt !== null &&
          current()
        );
      };

    let result: ExecutionResult<T>;

    try {
      result = await operation(guardedAdoption);
    } catch {
      result = Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    } finally {
      active = false;
    }

    const adopted = receipt as AdoptionReceipt | null;

    const confirmed =
      runtimeValid() &&
      result.kind === 'COMPLETED' &&
      result.value.kind === 'SESSION_FINALIZED' &&
      adopted !== null &&
      result.value === adopted.evidence &&
      this.#state.isCurrentGeneration(
        adopted.generation,
      ) &&
      this.#state.getSessionLifecycleId() ===
        adopted.lifecycleId;

    if (confirmed) {
      return result;
    }

    if (
      adopted !== null &&
      this.#state.isCurrentGeneration(
        adopted.generation,
      ) &&
      this.#state.getSessionLifecycleId() ===
        adopted.lifecycleId
    ) {
      this.#restriction.restrict(
        adopted.lifecycleId,
        this.#state.getSessionLifecycleId(),
      );
    }

    if (
      adopted !== null ||
      (
        result.kind === 'COMPLETED' &&
        result.value.kind === 'SESSION_FINALIZED'
      )
    ) {
      return Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    }

    if (!runtimeValid()) {
      return Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    }

    return result;
  }
}
