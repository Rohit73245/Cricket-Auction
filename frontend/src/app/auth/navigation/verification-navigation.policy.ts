export interface VerificationCredentialHandoff {
  discard(): void;
}

/**
 * A retained verification credential belongs exclusively
 * to the initial clean verification navigation.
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
  ) {}

  navigationStarted(url: unknown): void {
    if (this.#discarded) {
      return;
    }

    if (
      !this.#initialNavigationObserved &&
      url === '/auth/verify-email'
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
