import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { AuthApiService } from './auth-api.service';

import {
  parseVerifyEmailResponse,
} from '../models/auth-response.validation';

import {
  parseOneTimeTokenFragment,
} from '../validation/one-time-token.policy';

import {
  classifyEmailVerificationFailure,
  type EmailVerificationOutcome,
} from '../validation/email-verification-outcome.policy';

export type EmailVerificationWorkflowResult =
  Readonly<{
    kind: EmailVerificationOutcome | 'BUSY';
  }>;

@Injectable({ providedIn: 'root' })
export class EmailVerificationWorkflowService {
  readonly #api = inject(AuthApiService);

  #pending = false;

  async verify(
    token: unknown,
  ): Promise<EmailVerificationWorkflowResult> {
    if (this.#pending) {
      return { kind: 'BUSY' };
    }

    if (
      typeof token !== 'string' ||
      token.length !== 43 ||
      parseOneTimeTokenFragment('#token=' + token) !== token
    ) {
      return { kind: 'INVALID_LINK' };
    }

    this.#pending = true;

    try {
      const response = await firstValueFrom(
        this.#api.verifyEmail({ token }),
      );

      parseVerifyEmailResponse(response);

      return { kind: 'VERIFIED' };
    } catch (error) {
      return {
        kind: classifyEmailVerificationFailure(error),
      };
    } finally {
      this.#pending = false;
    }
  }
}
