import {
  Injectable,
  signal,
} from '@angular/core';

export interface SessionValidationRestriction {
  readonly lifecycleId: number;
  readonly revision: number;
}

function validIdentifier(
  value: unknown,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

/**
 * Application-instance restriction for unconfirmed
 * authenticated session validation.
 *
 * Stores lifecycle metadata only.
 *
 * No credentials, browser storage, HTTP requests,
 * session revocation or cookie mutations.
 *
 * A stale validation result cannot release a newer
 * restriction, even within the same session lifecycle.
 */
@Injectable({ providedIn: 'root' })
export class SessionValidationRestrictionService {
  readonly #restriction =
    signal<SessionValidationRestriction | null>(null);

  #revision = 0;

  // An unresolved reset may commit after a successful
  // read-only session validation. Ordinary validation
  // must never release this lifecycle-bound barrier.
  #unresolvedResetLifecycleId: number | null = null;

  hasUnresolvedReset(
    currentLifecycleId: number | null,
  ): boolean {
    return (
      validIdentifier(currentLifecycleId) &&
      this.#unresolvedResetLifecycleId === currentLifecycleId
    );
  }

  retainAfterUnconfirmedReset(
    expectedLifecycleId: number,
    currentLifecycleId: number | null,
  ): boolean {
    if (
      !validIdentifier(expectedLifecycleId) ||
      !validIdentifier(currentLifecycleId) ||
      expectedLifecycleId !== currentLifecycleId
    ) {
      return false;
    }

    this.#unresolvedResetLifecycleId = expectedLifecycleId;

    this.restrict(
      expectedLifecycleId,
      currentLifecycleId,
    );

    return true;
  }

  readonly restriction =
    this.#restriction.asReadonly();

  restrict(
    expectedLifecycleId: number,
    currentLifecycleId: number | null,
  ): SessionValidationRestriction | null {
    if (
      !validIdentifier(expectedLifecycleId) ||
      !validIdentifier(currentLifecycleId) ||
      expectedLifecycleId !== currentLifecycleId
    ) {
      return null;
    }

    const revision = this.#revision + 1;

    if (!Number.isSafeInteger(revision)) {
      throw new Error(
        'Session validation restriction unavailable.',
      );
    }

    this.#revision = revision;

    const restriction = Object.freeze({
      lifecycleId: expectedLifecycleId,
      revision,
    });

    this.#restriction.set(restriction);

    return restriction;
  }

  isRestricted(
    currentLifecycleId: number | null,
  ): boolean {
    if (this.hasUnresolvedReset(currentLifecycleId)) {
      return true;
    }

    const restriction = this.#restriction();

    if (restriction === null) {
      return (
        this.#unresolvedResetLifecycleId !== null &&
        currentLifecycleId !== null &&
        !validIdentifier(currentLifecycleId)
      );
    }

    if (currentLifecycleId === null) {
      return false;
    }

    if (!validIdentifier(currentLifecycleId)) {
      return true;
    }

    return (
      restriction.lifecycleId === currentLifecycleId
    );
  }

  /**
   * Release only the exact restriction for which
   * authoritative validation has succeeded.
   *
   * The caller must independently verify the server
   * response and current authentication generation.
   */
  releaseAfterValidation(
    expected: SessionValidationRestriction,
    currentLifecycleId: number | null,
  ): boolean {
    const restriction = this.#restriction();

    if (
      restriction === null ||
      restriction !== expected ||
      this.hasUnresolvedReset(currentLifecycleId) ||
      !validIdentifier(currentLifecycleId) ||
      restriction.lifecycleId !== currentLifecycleId
    ) {
      return false;
    }

    this.#restriction.set(null);

    return true;
  }

  /**
   * Discard obsolete metadata only after the associated
   * authenticated lifecycle has ended or been replaced.
   *
   * Never release a restriction for the current session.
   */
  discardObsolete(
    currentLifecycleId: number | null,
  ): boolean {
    if (
      currentLifecycleId !== null &&
      !validIdentifier(currentLifecycleId)
    ) {
      return false;
    }

    let discardedReset = false;

    if (
      this.#unresolvedResetLifecycleId !== null &&
      this.#unresolvedResetLifecycleId !== currentLifecycleId
    ) {
      this.#unresolvedResetLifecycleId = null;
      discardedReset = true;
    }

    const restriction = this.#restriction();

    if (restriction === null) {
      return discardedReset;
    }

    if (
      currentLifecycleId !== null &&
      !validIdentifier(currentLifecycleId)
    ) {
      return false;
    }

    if (
      restriction.lifecycleId === currentLifecycleId
    ) {
      return discardedReset;
    }

    this.#restriction.set(null);

    return true;
  }
}
