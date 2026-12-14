import { inject, Injectable } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

import { AuthApiService } from './auth-api.service';

import { AuthStateService } from '../state/auth-state.service';

import {
  SessionValidationRestrictionService,
} from './session-validation-restriction.service';


import {
  AuthSessionService,
} from './auth-session.service';

import {
  SessionReconciliationService,
} from './session-reconciliation.service';


import {
  AuthResponseValidationError,
  parseResetPasswordResponse,
} from '../models/auth-response.validation';

import {
  isCanonicalOneTimeToken,
} from '../validation/one-time-token.policy';

import {
  isValidRegistrationPassword,
  registrationPasswordsMatch,
} from '../validation/registration-validation.policy';

export type ResetPasswordOutcome =
  | 'RESET'
  | 'INVALID_LINK'
  | 'INVALID_PASSWORD'
  | 'PASSWORD_MISMATCH'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'UNCONFIRMED'
  | 'INVALID_RESPONSE'
  | 'BUSY';

export type ResetPasswordWorkflowResult =
  Readonly<{
    kind: ResetPasswordOutcome;
  }>;

function classifyResetFailure(
  error: unknown,
): ResetPasswordOutcome {
  if (error instanceof AuthResponseValidationError) {
    return 'INVALID_RESPONSE';
  }

  if (!(error instanceof HttpErrorResponse)) {
    return 'UNCONFIRMED';
  }

  switch (error.status) {
    case 400:
      return 'INVALID_LINK';

    case 429:
      return 'RATE_LIMITED';

    case 503:
      return 'UNAVAILABLE';

    default:
      return 'UNCONFIRMED';
  }
}

/**
 * Explicit password-reset submission.
 *
 * The backend owns token consumption, password mutation
 * and revocation of the target account's sessions.
 *
 * This workflow never establishes, refreshes, clears
 * or revokes a browser authentication session.
 *
 * Credentials are not retained as instance properties.
 * Failed or uncertain requests are never retried.
 */
@Injectable({ providedIn: 'root' })
export class ResetPasswordWorkflowService {
  readonly #api = inject(AuthApiService);

  readonly #state = inject(AuthStateService);

  readonly #restriction = inject(
    SessionValidationRestrictionService,
  );

  readonly #session = inject(AuthSessionService);

  readonly #reconciliation = inject(
    SessionReconciliationService,
  );


  #pending = false;

  async reset(
    token: unknown,
    password: unknown,
    confirmPassword: unknown,
  ): Promise<ResetPasswordWorkflowResult> {
    if (this.#pending) {
      return { kind: 'BUSY' };
    }

    if (!isCanonicalOneTimeToken(token)) {
      return { kind: 'INVALID_LINK' };
    }

    if (!isValidRegistrationPassword(password)) {
      return { kind: 'INVALID_PASSWORD' };
    }

    if (
      typeof confirmPassword !== 'string' ||
      !registrationPasswordsMatch(
        password,
        confirmPassword,
      )
    ) {
      return { kind: 'PASSWORD_MISMATCH' };
    }

    this.#pending = true;

    try {
      const operation =
        await this.#session.runExclusiveSessionOperation(
          async (): Promise<ResetPasswordWorkflowResult> => {
            const lifecycleId =
              this.#state.getSessionLifecycleId();

            const retainUnresolvedRestriction = (): void => {
              if (lifecycleId !== null) {
                this.#restriction.retainAfterUnconfirmedReset(
                  lifecycleId,
                  this.#state.getSessionLifecycleId(),
                );
              }
            };

            let outcome: ResetPasswordOutcome;

            try {
              const response = await firstValueFrom(
                this.#api.resetPassword({
                  token,
                  password,
                  confirmPassword,
                }),
              );

              parseResetPasswordResponse(response);

              outcome = 'RESET';
            } catch (error: unknown) {
              outcome = classifyResetFailure(error);
            }

            if (
              outcome === 'RESET' ||
              outcome === 'UNAVAILABLE' ||
              outcome === 'UNCONFIRMED' ||
              outcome === 'INVALID_RESPONSE'
            ) {
              if (outcome !== 'RESET') {
                // The backend mutation may still be running.
                // Successful read-only validation is insufficient
                // to establish its final outcome.
                retainUnresolvedRestriction();
              }

              if (
                this.#state.getSessionLifecycleId() ===
                lifecycleId
              ) {
                try {
                  await this.#reconciliation
                    .reconcileCurrentSession();
                } catch {
                  // Establish the barrier before exclusive
                  // execution ends, even if reconciliation
                  // failed before establishing its own restriction.
                  retainUnresolvedRestriction();

                  return { kind: 'UNCONFIRMED' };
                }
              }
            }

            return { kind: outcome };
          },
        );

      return operation.kind === 'BUSY'
        ? { kind: 'BUSY' }
        : operation.value;
    } catch {
      return { kind: 'UNCONFIRMED' };
    } finally {
      this.#pending = false;
    }
  }
}
