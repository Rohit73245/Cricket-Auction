import {
  isCanonicalOneTimeToken,
} from '../validation/one-time-token.policy';

import {
  isValidRegistrationPassword,
  registrationPasswordsMatch,
} from '../validation/registration-validation.policy';

import type {
  ResetPasswordWorkflowResult,
} from './reset-password-workflow.service';

export type ResetPasswordPageState =
  | 'IDLE'
  | 'READY'
  | 'SUBMITTING'
  | 'DESTROYED'
  | ResetPasswordWorkflowResult['kind'];

export interface ResetPasswordExecutor {
  reset(
    token: unknown,
    password: unknown,
    confirmPassword: unknown,
  ): Promise<ResetPasswordWorkflowResult>;
}

/**
 * Owns a single reset-link lifecycle.
 *
 * The token is retained privately in memory until
 * submission or abandonment.
 *
 * Passwords are never retained as instance properties.
 * A dispatched mutation cannot be automatically retried.
 * Destruction does not imply server cancellation.
 */
export class ResetPasswordLifecycle {
  #state: ResetPasswordPageState = 'IDLE';

  #token: string | null = null;

  constructor(
    private readonly executor: ResetPasswordExecutor,
    private readonly publish: (
      state: ResetPasswordPageState,
    ) => void,
  ) {}

  get state(): ResetPasswordPageState {
    return this.#state;
  }

  #transition(
    state: ResetPasswordPageState,
  ): void {
    this.#state = state;
    this.publish(state);
  }

  initialize(token: unknown): void {
    if (this.#state !== 'IDLE') {
      return;
    }

    if (!isCanonicalOneTimeToken(token)) {
      this.#transition('INVALID_LINK');
      return;
    }

    this.#token = token;
    this.#transition('READY');
  }

  async submit(
    password: unknown,
    confirmPassword: unknown,
  ): Promise<void> {
    if (
      this.#state !== 'READY' &&
      this.#state !== 'INVALID_PASSWORD' &&
      this.#state !== 'PASSWORD_MISMATCH'
    ) {
      return;
    }

    if (this.#token === null) {
      this.#transition('INVALID_LINK');
      return;
    }

    if (!isValidRegistrationPassword(password)) {
      this.#transition('INVALID_PASSWORD');
      return;
    }

    if (
      !registrationPasswordsMatch(
        password,
        confirmPassword,
      )
    ) {
      this.#transition('PASSWORD_MISMATCH');
      return;
    }

    const token = this.#token;

    // Discard the retained credential before dispatch.
    // A submitted link cannot be reused by this instance.
    this.#token = null;

    this.#transition('SUBMITTING');

    // A synchronous observer may destroy the page.
    if (this.state !== 'SUBMITTING') {
      return;
    }

    let outcome: ResetPasswordWorkflowResult;

    try {
      outcome = await this.executor.reset(
        token,
        password,
        confirmPassword,
      );
    } catch {
      outcome = { kind: 'UNCONFIRMED' };
    }

    // Ignore results from an abandoned page.
    if (this.state !== 'SUBMITTING') {
      return;
    }

    switch (outcome?.kind) {
      case 'RESET':
      case 'INVALID_LINK':
      case 'RATE_LIMITED':
      case 'UNAVAILABLE':
      case 'UNCONFIRMED':
      case 'INVALID_RESPONSE':
      case 'BUSY':
        this.#transition(outcome.kind);
        return;

      default:
        // Local validation already succeeded.
        // Unexpected outcomes must not permit replay.
        this.#transition('UNCONFIRMED');
    }
  }

  destroy(): void {
    this.#token = null;
    this.#state = 'DESTROYED';
  }
}
