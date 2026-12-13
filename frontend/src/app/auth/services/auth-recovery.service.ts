import {
  computed,
  Injector,
  inject,
  Injectable,
  signal,
} from '@angular/core';

import { firstValueFrom } from 'rxjs';
import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';
import { AuthStateService } from '../state/auth-state.service';

export type DedicatedRecoveryResult =
  | 'RECOVERED'
  | 'NOT_REQUIRED'
  | 'NO_CREDENTIAL'
  | 'BUSY'
  | 'UNCONFIRMED'
  | 'STATE_CHANGED';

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
  readonly #injector = inject(Injector);
  readonly #retrying = signal(false);
  readonly retrying = this.#retrying.asReadonly();

  readonly #required = signal(false);

  readonly #pendingCredential =
    signal<string | null>(null);

  readonly required = this.#required.asReadonly();

  readonly hasRecoveryCredential = computed(
    () => this.#pendingCredential() !== null,
  );

  requireRecovery(
    accessToken?: string,
  ): void {
    // Preserve the original recovery target.
    // A later activation must not replace it.
    if (this.#required()) {
      return;
    }

    if (
      typeof accessToken === 'string' &&
      accessToken.length <= 4096 &&
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
        accessToken,
      ) &&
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
  async retryRecovery(): Promise<DedicatedRecoveryResult> {
    if (!this.#required()) {
      return 'NOT_REQUIRED';
    }

    if (this.#retrying()) {
      return 'BUSY';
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

      const operation =
        await session.runExclusiveSessionOperation(
          async (): Promise<DedicatedRecoveryResult> => {
            const generation = state.getGeneration();

            if (
              state.status() !== 'ANONYMOUS' ||
              state.getSessionLifecycleId() !== null
            ) {
              return 'STATE_CHANGED';
            }

            try {
              await firstValueFrom(
                api.recoverSession(credential),
              );
            } catch {
              return 'UNCONFIRMED';
            }

            if (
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

      return operation.kind === 'BUSY'
        ? 'BUSY'
        : operation.value;
    } catch {
      return 'UNCONFIRMED';
    } finally {
      this.#retrying.set(false);
    }
  }
}
