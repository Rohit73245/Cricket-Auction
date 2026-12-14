import {
  captureOneTimeToken,
  type OneTimeTokenBrowser,
  type OneTimeTokenRoute,
  type OneTimeTokenCaptureResult,
} from '../validation/one-time-token-capture.policy';

export type VerificationHandoffResult =
  | OneTimeTokenCaptureResult
  | Readonly<{ kind: 'ALREADY_CONSUMED' }>;

/**
 * Temporary, single-consumption handoff for an
 * initial email-token document navigation.
 *
 * Never persists credentials or performs HTTP calls.
 * Credentials remain bound to their original route.
 */
export class OneTimeTokenHandoff {
  #result: OneTimeTokenCaptureResult | null = null;
  #initialized = false;
  #consumed = false;
  #route: OneTimeTokenRoute | null = null;

  initialize(browser: OneTimeTokenBrowser): void {
    if (this.#initialized || this.#consumed) {
      return;
    }

    this.#initialized = true;

    try {
      const pathname = browser.location.pathname;

      if (
        pathname !== '/auth/verify-email' &&
        pathname !== '/auth/reset-password'
      ) {
        this.#result = { kind: 'WRONG_ROUTE' };
        return;
      }

      this.#route = pathname;

      this.#result = captureOneTimeToken(
        browser,
        pathname,
      );
    } catch {
      this.#result = { kind: 'CLEANUP_FAILED' };
      this.#route = null;
    }
  }

  consume(
    browser: OneTimeTokenBrowser,
    expectedRoute: OneTimeTokenRoute = '/auth/verify-email',
  ): VerificationHandoffResult {
    if (this.#consumed) {
      return { kind: 'ALREADY_CONSUMED' };
    }

    this.#consumed = true;

    const result = this.#result;
    const route = this.#route;

    this.#route = null;

    // Release the retained credential before returning.
    this.#result = null;

    if (!this.#initialized || result === null) {
      return { kind: 'MISSING' };
    }

    try {
      if (
        route !== expectedRoute ||
        browser.location.pathname !== expectedRoute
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

  get initialRoute(): OneTimeTokenRoute | null {
    return this.#route;
  }

  discard(): void {
    this.#route = null;
    this.#result = null;
    this.#consumed = true;
  }
}
