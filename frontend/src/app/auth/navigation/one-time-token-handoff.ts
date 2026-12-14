import {
  captureOneTimeToken,
  type OneTimeTokenBrowser,
  type OneTimeTokenCaptureResult,
} from '../validation/one-time-token-capture.policy';

export type VerificationHandoffResult =
  | OneTimeTokenCaptureResult
  | Readonly<{ kind: 'ALREADY_CONSUMED' }>;

/**
 * Temporary, single-consumption handoff for an
 * initial email verification document navigation.
 *
 * Never persists credentials or performs HTTP calls.
 * Password recovery integration is intentionally
 * deferred to its own checkpoint.
 */
export class OneTimeTokenHandoff {
  #result: OneTimeTokenCaptureResult | null = null;
  #initialized = false;
  #consumed = false;

  initialize(browser: OneTimeTokenBrowser): void {
    if (this.#initialized || this.#consumed) {
      return;
    }

    this.#initialized = true;

    this.#result = captureOneTimeToken(
      browser,
      '/auth/verify-email',
    );
  }

  consume(
    browser: OneTimeTokenBrowser,
  ): VerificationHandoffResult {
    if (this.#consumed) {
      return { kind: 'ALREADY_CONSUMED' };
    }

    this.#consumed = true;

    const result = this.#result;

    // Release the retained credential before returning.
    this.#result = null;

    if (!this.#initialized || result === null) {
      return { kind: 'MISSING' };
    }

    try {
      if (
        browser.location.pathname !== '/auth/verify-email'
      ) {
        return { kind: 'WRONG_ROUTE' };
      }

      if (
        browser.location.search !== '' ||
        browser.location.hash !== ''
      ) {
        return { kind: 'CLEANUP_FAILED' };
      }
    } catch {
      return { kind: 'CLEANUP_FAILED' };
    }

    return result;
  }

  discard(): void {
    this.#result = null;
    this.#consumed = true;
  }
}
