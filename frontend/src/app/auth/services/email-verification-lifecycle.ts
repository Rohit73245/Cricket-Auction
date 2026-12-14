import {
  isCanonicalOneTimeToken,
} from '../validation/one-time-token.policy';

import type {
  EmailVerificationWorkflowResult,
} from './email-verification-workflow.service';

export type EmailVerificationPageState =
  | 'IDLE'
  | 'VERIFYING'
  | 'DESTROYED'
  | EmailVerificationWorkflowResult['kind'];

export interface EmailVerificationExecutor {
  verify(
    token: unknown,
  ): Promise<EmailVerificationWorkflowResult>;
}

/**
 * A single verification attempt per page instance.
 *
 * Credentials are not retained as instance properties.
 * Destroyed instances cannot publish late results.
 * Destroying a page does not imply server cancellation.
 */
export class EmailVerificationLifecycle {
  #state: EmailVerificationPageState = 'IDLE';

  constructor(
    private readonly executor: EmailVerificationExecutor,
    private readonly publish: (
      state: EmailVerificationPageState,
    ) => void,
  ) {}

  get state(): EmailVerificationPageState {
    return this.#state;
  }

  #transition(
    state: EmailVerificationPageState,
  ): void {
    this.#state = state;
    this.publish(state);
  }

  async start(token: unknown): Promise<void> {
    if (this.#state !== 'IDLE') {
      return;
    }

    if (!isCanonicalOneTimeToken(token)) {
      this.#transition('INVALID_LINK');
      return;
    }

    this.#transition('VERIFYING');

    // A synchronous observer may destroy the page.
    if (this.state !== 'VERIFYING') {
      return;
    }

    let outcome: EmailVerificationWorkflowResult;

    try {
      outcome = await this.executor.verify(token);
    } catch {
      outcome = { kind: 'UNCONFIRMED' };
    }

    // Ignore late results after page destruction.
    if (this.state !== 'VERIFYING') {
      return;
    }

    switch (outcome?.kind) {
      case 'VERIFIED':
      case 'INVALID_LINK':
      case 'RATE_LIMITED':
      case 'UNAVAILABLE':
      case 'UNCONFIRMED':
      case 'INVALID_RESPONSE':
      case 'BUSY':
        this.#transition(outcome.kind);
        return;

      default:
        this.#transition('UNCONFIRMED');
    }
  }

  destroy(): void {
    // Never publish to a destroyed view.
    this.#state = 'DESTROYED';
  }
}
