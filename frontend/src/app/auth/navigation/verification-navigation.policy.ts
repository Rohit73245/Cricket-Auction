import type {
  OneTimeTokenRoute,
} from '../validation/one-time-token-capture.policy';

export interface VerificationCredentialHandoff {
  discard(): void;
}

/**
 * A retained email-token credential belongs exclusively
 * to its original clean initial navigation.
 *
 * Any other navigation permanently discards it.
 * No credential is accepted from router URLs.
 */
export class VerificationNavigationPolicy {
  #initialNavigationObserved = false;
  #discarded = false;

  constructor(
    private readonly handoff:
      VerificationCredentialHandoff,

    private readonly expectedRoute:
      OneTimeTokenRoute | null = '/auth/verify-email',
  ) {}

  navigationStarted(url: unknown): void {
    if (this.#discarded) {
      return;
    }

    if (
      !this.#initialNavigationObserved &&
      this.expectedRoute !== null &&
      url === this.expectedRoute
    ) {
      this.#initialNavigationObserved = true;
      return;
    }

    this.discard();
  }

  navigationInterrupted(): void {
    this.discard();
  }

  destroy(): void {
    this.discard();
  }

  private discard(): void {
    if (this.#discarded) {
      return;
    }

    this.#discarded = true;
    this.handoff.discard();
  }
}
