import { computed, Injectable, signal } from '@angular/core';

import {
  parseBrowserLogoutMetadata,
  sameBrowserLogoutMetadata,
  type BrowserLogoutMetadata,
} from './browser-coordination-metadata.policy';

export interface StartupRevocationInspection {
  readonly currentRevision: () => bigint;
  readonly revision: bigint | null;
}

export interface RevocationRestrictionOwner {
  readonly kind: 'LOGOUT' | 'RECONCILIATION';
  readonly generation: number;
  readonly lifecycleId: number;
  readonly userId: string;
  readonly sessionId: string;
  readonly contextSlot: string;
  readonly originalRevision: string;
  readonly requestId: string | null;
}

/**
 * Application-instance-only restriction.
 *
 * No credentials, browser storage writes, server mutations
 * or cross-tab activation.
 *
 * Claims and releases must originate from the corresponding
 * exact lock-held coordination workflow.
 */
@Injectable({ providedIn: 'root' })
export class BrowserRevocationRestriction {
  readonly #owner = signal<RevocationRestrictionOwner | null>(null);

  // Independent reconstructed ownership contains only the
  // validated non-secret durable marker. Do not invent
  // session identity or replace an existing recovery owner.
  readonly #reconstructed = signal<BrowserLogoutMetadata | null>(null);

  readonly #reconstructionConflict = signal(false);

  readonly #startupInspection = signal<StartupRevocationInspection | null>(null);

  readonly #confirmedStartupInspection = signal<StartupRevocationInspection | null>(null);

  readonly required = computed(() => {
    if (
      this.#owner() !== null ||
      this.#reconstructed() !== null ||
      this.#reconstructionConflict()
    ) {
      return true;
    }

    const inspection = this.#startupInspection();

    if (inspection === null) {
      return false;
    }

    return (
      this.#confirmedStartupInspection() !== inspection || !this.isCurrentInspection(inspection)
    );
  });

  /**
   * Presentation-only classification of an in-progress
   * startup inspection. Never releases a restriction.
   */
  isOnlyPendingStartupInspection(): boolean {
    if (
      this.#owner() !== null ||
      this.#reconstructed() !== null ||
      this.#reconstructionConflict()
    ) {
      return false;
    }

    const inspection = this.#startupInspection();

    return (
      inspection !== null &&
      this.#confirmedStartupInspection() !== inspection &&
      this.isCurrentInspection(inspection)
    );
  }

  /**
   * Explicit coordinated startup begins a new read-only
   * inspection fence. No request or storage write is performed.
   */
  beginStartupInspection(currentRevision: () => bigint): StartupRevocationInspection {
    let revision: bigint | null = null;

    try {
      const value = currentRevision();

      if (typeof value === 'bigint' && value >= 0n) {
        revision = value;
      }
    } catch {
      // Unavailable runtime evidence remains restricted.
    }

    const inspection = Object.freeze({
      currentRevision,
      revision,
    });

    this.#startupInspection.set(inspection);
    this.#confirmedStartupInspection.set(null);

    return inspection;
  }

  /**
   * Called only by lock-held inspection after parsing an exact
   * logout-specific marker.
   */
  observeReconstructedLogout(
    inspection: StartupRevocationInspection,
    value: BrowserLogoutMetadata,
  ): boolean {
    if (!this.isCurrentInspection(inspection)) {
      return false;
    }

    try {
      const marker = parseBrowserLogoutMetadata(value);

      const existing = this.#reconstructed();

      if (existing !== null) {
        if (!sameBrowserLogoutMetadata(existing, marker)) {
          // A different marker is not proof that the
          // original unresolved recovery was completed.
          this.#reconstructionConflict.set(true);
          return false;
        }

        return !this.#reconstructionConflict();
      }

      const owner = this.#owner();

      // The exact already-owned logout remains protected
      // by its original in-memory ownership. Do not create
      // an additional duplicate reconstructed owner.
      if (
        owner !== null &&
        owner.kind === 'LOGOUT' &&
        owner.contextSlot === marker.context.slot &&
        owner.originalRevision === marker.context.revision &&
        (marker.preparation === null || marker.preparation.requestId === owner.requestId)
      ) {
        return true;
      }

      this.#reconstructed.set(marker);

      return true;
    } catch {
      return false;
    }
  }

  /**
   * Successful local inspection resolves only its own
   * startup fence. It cannot release any logout owner.
   */
  confirmStartupInspection(inspection: StartupRevocationInspection): boolean {
    if (!this.isCurrentInspection(inspection)) {
      return false;
    }

    this.#confirmedStartupInspection.set(inspection);

    return true;
  }

  /**
   * Release only the exact reconstructed logout marker.
   *
   * Internal caller must hold the existing browser lock
   * and independently verify authoritative cancellation
   * or committed acknowledgement together with exact
   * final durable persistence.
   *
   * This does not release the startup inspection fence,
   * original in-memory owner or unrelated recovery.
   */
  releaseReconstructedLogout(expected: BrowserLogoutMetadata): boolean {
    try {
      const retained = this.#reconstructed();

      if (
        retained === null ||
        this.#reconstructionConflict() ||
        !sameBrowserLogoutMetadata(retained, parseBrowserLogoutMetadata(expected))
      ) {
        return false;
      }

      this.#reconstructed.set(null);

      return true;
    } catch {
      return false;
    }
  }


  /**
   * Read-only ownership check for the exact reconstructed
   * expired logout workflow.
   *
   * Independent in-memory recovery owners are not eligible.
   * This check does not release any restriction.
   */
  ownsReconstructedLogout(expected: BrowserLogoutMetadata): boolean {
    try {
      const retained = this.#reconstructed();

      return (
        this.#owner() === null &&
        retained !== null &&
        !this.#reconstructionConflict() &&
        sameBrowserLogoutMetadata(retained, expected)
      );
    } catch {
      return false;
    }
  }

  /**
   * Automatic inspection is eligible only for a previously
   * confirmed startup fence invalidated by a newer runtime
   * revision. Existing recovery owners remain independent.
   */
  canInspectInvalidatedStartup(): boolean {
    if (
      this.#owner() !== null ||
      this.#reconstructed() !== null ||
      this.#reconstructionConflict()
    ) {
      return false;
    }

    const inspection = this.#startupInspection();

    if (
      inspection === null ||
      inspection.revision === null ||
      this.#confirmedStartupInspection() !== inspection
    ) {
      return false;
    }

    try {
      const revision = inspection.currentRevision();

      return typeof revision === 'bigint' && revision > inspection.revision;
    } catch {
      return false;
    }
  }

  /**
   * Internal lock-held workflow boundary.
   *
   * The caller must already have verified exact authoritative
   * session evidence, unchanged durable metadata and current
   * authentication identity.
   *
   * Never releases any separately owned recovery restriction.
   */
  confirmInvalidatedStartup(expectedRevision: bigint): boolean {
    const previous = this.#startupInspection();

    if (previous === null || !this.canInspectInvalidatedStartup()) {
      return false;
    }

    try {
      if (typeof expectedRevision !== 'bigint' || previous.currentRevision() !== expectedRevision) {
        return false;
      }

      const inspection = this.beginStartupInspection(previous.currentRevision);

      return inspection.revision === expectedRevision && this.confirmStartupInspection(inspection);
    } catch {
      return false;
    }
  }

  /** Healthy scheduled checks require an already confirmed startup. */
  canInspectCurrentStartup(): boolean {
    const inspection = this.#startupInspection();
    return (
      this.#owner() === null &&
      this.#reconstructed() === null &&
      !this.#reconstructionConflict() &&
      inspection !== null &&
      this.#confirmedStartupInspection() === inspection &&
      this.isCurrentInspection(inspection)
    );
  }

  /** Only the automatic reconciliation's own retained owner is allowed. */
  ownsAutomaticReconciliation(owner: RevocationRestrictionOwner): boolean {
    const inspection = this.#startupInspection();
    return (
      owner.kind === 'RECONCILIATION' &&
      this.#owner() === owner &&
      this.#reconstructed() === null &&
      !this.#reconstructionConflict() &&
      inspection !== null &&
      this.#confirmedStartupInspection() === inspection
    );
  }

  private isCurrentInspection(inspection: StartupRevocationInspection): boolean {
    try {
      return (
        this.#startupInspection() === inspection &&
        inspection.revision !== null &&
        inspection.currentRevision() === inspection.revision
      );
    } catch {
      return false;
    }
  }

  claim(requested: RevocationRestrictionOwner): RevocationRestrictionOwner | null {
    const candidate = Object.freeze({
      kind: requested.kind,
      generation: requested.generation,
      lifecycleId: requested.lifecycleId,
      userId: requested.userId,
      sessionId: requested.sessionId,
      contextSlot: requested.contextSlot,
      originalRevision: requested.originalRevision,
      requestId: requested.requestId,
    });

    const current = this.#owner();

    if (current !== null) {
      // Exact retries retain the same ownership object.
      // Unrelated operations cannot replace the owner.
      return JSON.stringify(current) === JSON.stringify(candidate) ? current : null;
    }

    this.#owner.set(candidate);

    return candidate;
  }

  /**
   * Only the original ownership object may release a
   * completed local revocation finalization.
   */
  releaseFinalized(expected: RevocationRestrictionOwner): boolean {
    if (this.#owner() !== expected) {
      return false;
    }

    this.#owner.set(null);

    return true;
  }

  /**
   * Exact verified preparation cancellation is distinct
   * from session finalization.
   *
   * Caller must already have obtained cancellation proof and
   * verified the resulting durable snapshot under the lock.
   */
  releaseCancelledPreparation(
    requestId: string,
    contextSlot: string,
    originalRevision: string,
  ): boolean {
    const current = this.#owner();

    if (
      current === null ||
      current.kind !== 'LOGOUT' ||
      current.requestId !== requestId ||
      current.contextSlot !== contextSlot ||
      current.originalRevision !== originalRevision
    ) {
      return false;
    }

    this.#owner.set(null);

    return true;
  }
}
