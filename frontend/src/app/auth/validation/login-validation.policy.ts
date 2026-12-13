import type {
  LoginRequest,
} from '../models/auth.models';

import type {
  AuthWorkflowFailureKind,
} from '../services/auth-workflow.service';

import {
  isValidRegistrationEmail,
  isValidRegistrationUsername,
  isValidRegistrationPassword,
} from './registration-validation.policy';

export type LoginField = keyof LoginRequest;

export type LoginValidationErrors =
  Readonly<Partial<Record<LoginField, string>>>;

const INVALID_TEXT_PATTERN =
  /[\uD800-\uDFFF]|\p{Cc}/u;

/**
 * Client-side screening only.
 *
 * The backend remains authoritative for identifier
 * normalization and email validation.
 */
export function isValidLoginIdentifier(
  value: unknown,
): boolean {
  if (
    typeof value !== 'string' ||
    INVALID_TEXT_PATTERN.test(value)
  ) {
    return false;
  }

  const trimmed = value.trim();

  return trimmed.includes('@')
    ? isValidRegistrationEmail(trimmed)
    : isValidRegistrationUsername(trimmed);
}

/**
 * Reuses the existing account password restrictions.
 *
 * No trimming, normalization or additional complexity
 * requirements are applied to the submitted password.
 */
export function isValidLoginPassword(
  value: unknown,
): boolean {
  return isValidRegistrationPassword(value);
}

export function validateLogin(
  request: LoginRequest,
): LoginValidationErrors {
  const errors:
    Partial<Record<LoginField, string>> = {};

  if (!isValidLoginIdentifier(request.identifier)) {
    errors.identifier =
      typeof request.identifier === 'string' &&
      request.identifier.trim().length === 0
        ? 'Enter your username or email address.'
        : 'Enter a valid username or email address.';
  }

  if (!isValidLoginPassword(request.password)) {
    errors.password =
      request.password === ''
        ? 'Enter your password.'
        : 'Enter a valid password.';
  }

  return Object.freeze(errors);
}

/**
 * Messages are selected exclusively from trusted,
 * application-defined strings.
 *
 * Never render a raw HTTP error, server response body,
 * credential, account identifier or exception message.
 */
const LOGIN_FAILURE_MESSAGES = Object.freeze({
  BUSY:
    'Another account operation is in progress.',

  ALREADY_AUTHENTICATED:
    'You are already signed in.',

  NOT_INITIALIZED:
    'Please wait for account initialization.',

  INVALID_REQUEST:
    'Please check your login details.',

  INVALID_CREDENTIALS:
    'Incorrect username, email or password.',

  FORBIDDEN:
    'Unable to sign in. Please try again later.',

  CONFLICT:
    'Unable to sign in right now. Please try again.',

  RATE_LIMITED:
    'Too many attempts. Please try again later.',

  INVALID_RESPONSE:
    'Unable to confirm sign-in. Please try again later.',

  SUPERSEDED:
    'Account state changed. Please try again.',

  SESSION_CLEANUP_UNCONFIRMED:
    'Sign-in failed and session cleanup could not be confirmed. Reload the page before trying again.',

  UNAVAILABLE:
    'Unable to sign in right now. Please try again later.',
} satisfies Record<AuthWorkflowFailureKind, string>);

export function loginFailureMessage(
  kind: unknown,
): string {
  if (
    typeof kind === 'string' &&
    Object.prototype.hasOwnProperty.call(
      LOGIN_FAILURE_MESSAGES,
      kind,
    )
  ) {
    return LOGIN_FAILURE_MESSAGES[
      kind as AuthWorkflowFailureKind
    ];
  }

  return LOGIN_FAILURE_MESSAGES.UNAVAILABLE;
}
