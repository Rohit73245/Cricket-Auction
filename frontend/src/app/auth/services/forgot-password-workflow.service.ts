import { HttpErrorResponse } from '@angular/common/http';

import {
  inject,
  Injectable,
} from '@angular/core';

import { firstValueFrom } from 'rxjs';

import { AuthApiService } from './auth-api.service';

import {
  isValidRegistrationEmail,
} from '../validation/registration-validation.policy';

import {
  AuthResponseValidationError,
  parseForgotPasswordResponse,
} from '../models/auth-response.validation';

export const FORGOT_PASSWORD_COOLDOWN_MS = 60_000;

export const FORGOT_PASSWORD_MESSAGE =
  'If an eligible account exists, a password reset email will be sent.';

export type ForgotPasswordOutcome =
  | 'ACCEPTED'
  | 'INVALID_EMAIL'
  | 'BUSY'
  | 'COOLDOWN'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'INVALID_RESPONSE'
  | 'UNCONFIRMED';

export type ForgotPasswordResult = Readonly<{
  kind: ForgotPasswordOutcome;
}>;

@Injectable({
  providedIn: 'root',
})
export class ForgotPasswordWorkflowService {
  readonly #api = inject(AuthApiService);

  #pending = false;
  #cooldownUntil = 0;

  isPending(): boolean {
    return this.#pending;
  }

  remainingCooldownSeconds(): number {
    return Math.max(
      0,
      Math.ceil(
        (this.#cooldownUntil - performance.now()) / 1000,
      ),
    );
  }

  async requestReset(
    presentedEmail: unknown,
  ): Promise<ForgotPasswordResult> {
    if (this.#pending) {
      return { kind: 'BUSY' };
    }

    if (!isValidRegistrationEmail(presentedEmail)) {
      return { kind: 'INVALID_EMAIL' };
    }

    if (this.remainingCooldownSeconds() > 0) {
      return { kind: 'COOLDOWN' };
    }

    const email = presentedEmail.trim();

    this.#pending = true;

    try {
      const response = await firstValueFrom(
        this.#api.forgotPassword({ email }),
      );

      const parsed =
        parseForgotPasswordResponse(response);

      if (parsed.message !== FORGOT_PASSWORD_MESSAGE) {
        return { kind: 'INVALID_RESPONSE' };
      }

      return { kind: 'ACCEPTED' };
    } catch (error: unknown) {
      if (error instanceof AuthResponseValidationError) {
        return { kind: 'INVALID_RESPONSE' };
      }

      if (error instanceof HttpErrorResponse) {
        if (error.status === 429) {
          return { kind: 'RATE_LIMITED' };
        }

        if (error.status === 503) {
          return { kind: 'UNAVAILABLE' };
        }
      }

      return { kind: 'UNCONFIRMED' };
    } finally {
      // A failed or interrupted response does not prove
      // that the server did not process the request.
      this.#cooldownUntil =
        performance.now() + FORGOT_PASSWORD_COOLDOWN_MS;

      this.#pending = false;
    }
  }
}
