import {
  inject,
  Injectable,
} from '@angular/core';

import { firstValueFrom } from 'rxjs';

import { AuthApiService } from './auth-api.service';

import { AuthStateService } from '../state/auth-state.service';

import {
  SessionValidationRestrictionService,
} from './session-validation-restriction.service';

import {
  decideSessionReconciliation,
  type SessionValidationOutcome,
} from '../validation/session-reconciliation.policy';

import {
  parseOwnAccountResponse,
} from '../models/auth-response.validation';

export type SessionReconciliationResult =
  | 'NO_SESSION'
  | 'SUPERSEDED'
  | 'PRESERVED'
  | 'RESTRICTED';

/**
 * Read-only server validation of the current local session.
 *
 * A generic HTTP 401 does not establish session revocation.
 * No refresh, logout, cookie mutation or credential issuance.
 * Only a matching successful validation releases restriction.
 */
@Injectable({ providedIn: 'root' })
export class SessionReconciliationService {
  readonly #api = inject(AuthApiService);

  readonly #state = inject(AuthStateService);

  readonly #restriction = inject(
    SessionValidationRestrictionService,
  );

  async reconcileCurrentSession():
    Promise<SessionReconciliationResult> {

    const lifecycleId =
      this.#state.getSessionLifecycleId();

    const generation =
      this.#state.getGeneration();

    const accountId =
      this.#state.account()?.id ?? null;

    if (lifecycleId === null) {
      return 'NO_SESSION';
    }

    const restriction = this.#restriction.restrict(
      lifecycleId,
      this.#state.getSessionLifecycleId(),
    );

    if (restriction === null) {
      return 'SUPERSEDED';
    }

    const token = this.#state.getAccessToken();

    let outcome: SessionValidationOutcome =
      'UNCONFIRMED';

    let validatedAccountId: string | null = null;

    if (token === null) {
      outcome = 'EXPIRED';
    } else {
      try {
        const response = await firstValueFrom(
          this.#api.me(token),
        );

        const account =
          parseOwnAccountResponse(response);

        validatedAccountId = account.id;

        outcome = 'VALID';
      } catch {
        // Includes HTTP 401, transport failures,
        // malformed responses and unavailable services.
        outcome = 'UNCONFIRMED';
      }
    }

    const decision = decideSessionReconciliation({
      expectedLifecycleId: lifecycleId,
      currentLifecycleId:
        this.#state.getSessionLifecycleId(),
      expectedGeneration: generation,
      currentGeneration:
        this.#state.getGeneration(),
      expectedAccountId: accountId,
      currentAccountId:
        this.#state.account()?.id ?? null,
      validatedAccountId,
      outcome,
    });

    if (decision === 'SUPERSEDED') {
      return 'SUPERSEDED';
    }

    if (
      decision === 'PRESERVE' &&
      token !== null &&
      this.#state.getAccessToken() === token
    ) {
      const released =
        this.#restriction.releaseAfterValidation(
          restriction,
          this.#state.getSessionLifecycleId(),
        );

      return released
        ? 'PRESERVED'
        : 'RESTRICTED';
    }

    // The current endpoint cannot establish authoritative
    // rejection independently of access-token validity.
    // Never clear local authentication based on HTTP 401.
    return 'RESTRICTED';
  }
}
