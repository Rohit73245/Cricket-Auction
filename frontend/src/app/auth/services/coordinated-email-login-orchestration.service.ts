import {
  inject,
  Injectable,
  signal,
} from '@angular/core';

import {
  BrowserAuthCoordinationService,
} from '../coordination/browser-auth-coordination.service';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  AuthRecoveryService,
} from './auth-recovery.service';

@Injectable({
  providedIn: 'root',
})
export class CoordinatedEmailLoginOrchestrationService {
  readonly #coordination = inject(
    BrowserAuthCoordinationService,
  );

  readonly #state = inject(AuthStateService);
  readonly #recovery = inject(AuthRecoveryService);
  #executing = false;

  readonly #uncertainGeneration =
    signal<number | null>(null);

  readonly uncertainGeneration =
    this.#uncertainGeneration.asReadonly();

  async execute(
    generation: number,
    identifier: string,
    password: string,
  ) {
    const current = (): boolean =>
      Number.isSafeInteger(generation) &&
      generation >= 0 &&
      this.#state.getGeneration() === generation &&
      this.#state.status() === 'ANONYMOUS' &&
      this.#state.getSessionLifecycleId() === null;

    type CapturedIdentity = Readonly<{
      operationId: string;
      contextRevision: string;
    }>;

    const capture: {
      identity: CapturedIdentity | null;
      conflict: boolean;
    } = {
      identity: null,
      conflict: false,
    };

    const observeIdentity = (
      identity: CapturedIdentity,
    ): void => {
      if (!current()) {
        throw new Error('Authentication state changed');
      }

      const candidate = Object.freeze({
        operationId: identity.operationId,
        contextRevision: identity.contextRevision,
      });

      if (capture.identity !== null) {
        if (
          capture.identity.operationId !== candidate.operationId ||
          capture.identity.contextRevision !== candidate.contextRevision
        ) {
          capture.conflict = true;
          throw new Error('Recovery identity conflict');
        }

        return;
      }

      capture.identity = candidate;
    };

    const uncertain = () => {
      if (
        current() &&
        this.#uncertainGeneration() === null
      ) {
        this.#uncertainGeneration.set(generation);
      }

      return Object.freeze({
        kind: 'UNCONFIRMED' as const,
      });
    };

    const recoverCaptured = () => {
      const identity = capture.identity;

      if (
        !current() ||
        capture.conflict ||
        identity === null
      ) {
        return uncertain();
      }

      try {
        if (
          this.#recovery.requireCoordinatedEmailRecovery(
            identity.operationId,
            identity.contextRevision,
            generation,
          )
        ) {
          return Object.freeze({
            kind: 'RECOVERY_REQUIRED' as const,
          });
        }
      } catch {
        return uncertain();
      }

      return uncertain();
    };

    if (
      !current() ||
      this.#recovery.required() ||
      this.#uncertainGeneration() !== null
    ) {
      return Object.freeze({
        kind: 'BLOCKED' as const,
      });
    }

    if (this.#executing) {
      return Object.freeze({
        kind: 'BUSY' as const,
      });
    }

    this.#executing = true;

    try {
      const result = await this.#coordination.executeLogin(
        {
          generation,
          lifecycleId: null,
          mode: 'ESTABLISH',
        },
        identifier,
        password,
        observeIdentity,
      );

      if (capture.conflict) {
        return uncertain();
      }

      if (
        result.kind === 'COMPLETED' &&
        result.value.kind === 'EMAIL_LOGIN_RECOVERY_REQUIRED'
      ) {
        if (!current()) {
          return Object.freeze({
            kind: 'SUPERSEDED' as const,
          });
        }

        if (
          capture.conflict ||
          (
            capture.identity !== null &&
            (
              capture.identity.operationId !==
                result.value.operationId ||
              capture.identity.contextRevision !==
                result.value.contextRevision
            )
          )
        ) {
          return uncertain();
        }

        const acquired =
          this.#recovery.requireCoordinatedEmailRecovery(
            result.value.operationId,
            result.value.contextRevision,
            generation,
          );

        if (!acquired) {
          return uncertain();
        }

        if (
          result.value.credentialRejected === true &&
          capture.identity !== null &&
          current() &&
          !capture.conflict
        ) {
          const finalized =
            await this.#recovery.finalizeRejectedEmailLogin(
              result.value.operationId,
              result.value.contextRevision,
              generation,
            );

          if (!current()) {
            return Object.freeze({
              kind: 'SUPERSEDED' as const,
            });
          }

          if (
            finalized === 'RECOVERED' &&
            !this.#recovery.required() &&
            !this.#recovery.hasIndependentRecoveryRestriction()
          ) {
            return Object.freeze({
              kind: 'INVALID_CREDENTIALS' as const,
            });
          }
        }

        return Object.freeze({
          kind: 'RECOVERY_REQUIRED' as const,
        });
      }

      if (
        result.kind === 'UNCONFIRMED' ||
        (
          result.kind === 'COMPLETED' &&
          result.value.kind === 'RECOVERY_REQUIRED'
        )
      ) {
        return recoverCaptured();
      }

      return Object.freeze({
        kind: 'EXECUTION_RESULT' as const,
        result,
      });
    } catch {
      return recoverCaptured();
    } finally {
      this.#executing = false;
    }
  }
}
