import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';

import { AuthStateService } from '../state/auth-state.service';
import { AuthStartupService } from '../services/auth-startup.service';
import { resolveAuthDestination } from './auth-destination.policy';

export type AuthNavigationResult =
  | 'NAVIGATED'
  | 'NOT_READY'
  | 'NOT_AUTHENTICATED'
  | 'STALE_SESSION'
  | 'IN_PROGRESS'
  | 'FAILED';

@Injectable({
  providedIn: 'root',
})
export class AuthNavigationService {
  readonly #router = inject(Router);
  readonly #state = inject(AuthStateService);
  readonly #startup = inject(AuthStartupService);

  #navigationPending = false;

  /**
   * Navigation is permitted only for the authenticated
   * session that requested it.
   *
   * This service does not modify authentication state,
   * issue credentials, or restore sessions.
   */
  async navigateAfterAuthentication(
    intendedDestination: unknown,
    expectedSessionLifecycleId: number,
  ): Promise<AuthNavigationResult> {
    if (this.#startup.status() !== 'COMPLETED') {
      return 'NOT_READY';
    }

    if (
      !this.#state.isAuthenticated() ||
      this.#state.account() === null
    ) {
      return 'NOT_AUTHENTICATED';
    }

    if (
      !Number.isSafeInteger(expectedSessionLifecycleId) ||
      this.#state.getSessionLifecycleId() !==
        expectedSessionLifecycleId
    ) {
      return 'STALE_SESSION';
    }

    if (this.#navigationPending) {
      return 'IN_PROGRESS';
    }

    const destination = resolveAuthDestination(
      intendedDestination,
    );

    this.#navigationPending = true;

    try {
      const navigated = await this.#router.navigateByUrl(
        destination,
        {
          replaceUrl: true,
        },
      );

      if (
        !this.#state.isAuthenticated() ||
        this.#state.getSessionLifecycleId() !==
          expectedSessionLifecycleId
      ) {
        return 'STALE_SESSION';
      }

      return navigated === true
        ? 'NAVIGATED'
        : 'FAILED';
    } catch {
      if (
        !this.#state.isAuthenticated() ||
        this.#state.getSessionLifecycleId() !==
          expectedSessionLifecycleId
      ) {
        return 'STALE_SESSION';
      }

      return 'FAILED';
    } finally {
      this.#navigationPending = false;
    }
  }
}
