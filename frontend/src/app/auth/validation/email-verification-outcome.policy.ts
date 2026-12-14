import { HttpErrorResponse } from '@angular/common/http';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

export type EmailVerificationFailure =
  | 'INVALID_LINK'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'UNCONFIRMED'
  | 'INVALID_RESPONSE';

export type EmailVerificationOutcome =
  | 'VERIFIED'
  | EmailVerificationFailure;

/**
 * Converts transport failures into credential-free outcomes.
 *
 * Never exposes error bodies, URLs, messages or headers.
 * Never assumes verification succeeded after a failure.
 */
export function classifyEmailVerificationFailure(
  error: unknown,
): EmailVerificationFailure {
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
