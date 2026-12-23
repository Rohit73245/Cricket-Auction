import { Injectable, inject } from '@angular/core';

import { BrowserAuthCoordinationService } from '../coordination/browser-auth-coordination.service';

import { CoordinatedAuthStartupService } from '../coordination/coordinated-auth-startup.service';

import { AuthStateService } from '../state/auth-state.service';

import { AuthRecoveryService } from './auth-recovery.service';

/**
 * Explicit anonymous authentication preparation.
 *
 * Context initialization never establishes authentication.
 * Existing refresh references and unresolved operations
 * cannot be replaced by a new login.
 */
@Injectable({ providedIn: 'root' })
export class ProductionAuthContextService {
  readonly #coordination = inject(BrowserAuthCoordinationService);

  readonly #startup = inject(CoordinatedAuthStartupService);

  readonly #state = inject(AuthStateService);

  readonly #recovery = inject(AuthRecoveryService);

  async prepare(generation: number): Promise<boolean> {
    const current = (): boolean =>
      this.#state.isCurrentGeneration(generation) &&
      this.#state.status() === 'ANONYMOUS' &&
      this.#state.getSessionLifecycleId() === null &&
      !this.#recovery.required();

    try {
      if (!current()) {
        return false;
      }

      const readiness = await this.#startup.reinspect();

      if (!current() || this.#startup.result() !== readiness) {
        return false;
      }

      if (
        readiness !== 'CONTEXT_REQUIRED' &&
        readiness !== 'CONTEXT_CONFIRMATION_REQUIRED' &&
        readiness !== 'CONTEXT_AVAILABLE'
      ) {
        return false;
      }

      const result = await this.#coordination.initializeContext();

      if (!current() || result.kind !== 'COMPLETED' || result.value.kind !== 'CONTEXT_AVAILABLE') {
        return false;
      }

      const metadata = result.value.metadata;

      // The context may have changed after startup
      // inspection. Never overwrite another session
      // or unresolved operation.
      return (
        metadata.context.revision !== '0' &&
        metadata.refresh === null &&
        metadata.operation === null &&
        metadata.preparation == null &&
        current()
      );
    } catch {
      return false;
    }
  }
}
