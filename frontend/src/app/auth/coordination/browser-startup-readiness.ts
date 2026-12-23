import type {
  BrowserRevocationRestriction,
  StartupRevocationInspection,
} from './browser-revocation-restriction.service';

import {
  parseBrowserCoordinationMetadata,
  parseBrowserLogoutMetadata,
} from './browser-coordination-metadata.policy';

import type { BrowserAuthLock, BrowserAuthLockResult } from './browser-auth-lock';

import type { BrowserCoordinationStorage } from './browser-coordination-storage';

export type StartupReadiness =
  | 'CONTEXT_REQUIRED'
  | 'CONTEXT_CONFIRMATION_REQUIRED'
  | 'CONTEXT_AVAILABLE'
  | 'RESTORATION_REQUIRED'
  | 'PREPARATION_RECOVERY_REQUIRED'
  | 'OPERATION_RECOVERY_REQUIRED'
  | 'LOGOUT_PREPARATION_RECOVERY_REQUIRED'
  | 'LOGOUT_OPERATION_RECOVERY_REQUIRED'
  | 'RECOVERY_REQUIRED';

/**
 * Read-only startup classification under the shared lock.
 *
 * Browser metadata is untrusted. No classification
 * establishes authentication or authorizes a mutation.
 */
export class BrowserStartupReadiness {
  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly now: () => number = Date.now,
    private readonly restriction?: BrowserRevocationRestriction,
    private readonly runtimeRevision?: () => bigint,
  ) {}

  inspect(): Promise<BrowserAuthLockResult<StartupReadiness>> {
    const inspection =
      this.restriction && this.runtimeRevision
        ? this.restriction.beginStartupInspection(this.runtimeRevision)
        : null;

    return this.lock.run(async () => {
      const result = this.classify(inspection);

      if (
        inspection !== null &&
        result !== 'RECOVERY_REQUIRED' &&
        !this.restriction?.confirmStartupInspection(inspection)
      ) {
        return 'RECOVERY_REQUIRED';
      }

      return result;
    });
  }

  private classify(inspection: StartupRevocationInspection | null): StartupReadiness {
    const current = this.storage.read();
    const now = this.now();

    if (!Number.isFinite(now) || now < 0) {
      return 'RECOVERY_REQUIRED';
    }

    if (current.kind === 'EMPTY') {
      return 'CONTEXT_REQUIRED';
    }

    if (current.kind === 'INVALID') {
      // Ordinary metadata intentionally rejects logout
      // markers. Use the dedicated parser without changing
      // ordinary session-issuance eligibility.
      return this.inspectLogoutMetadata(now, inspection);
    }

    if (current.kind !== 'AVAILABLE') {
      return 'RECOVERY_REQUIRED';
    }

    let metadata;

    try {
      metadata = parseBrowserCoordinationMetadata(current.metadata);
    } catch {
      return 'RECOVERY_REQUIRED';
    }

    if (now >= Date.parse(metadata.context.expiresAt)) {
      return 'RECOVERY_REQUIRED';
    }

    if (
      metadata.context.revision === '0' &&
      (metadata.operation !== null || metadata.preparation != null || metadata.refresh !== null)
    ) {
      return 'RECOVERY_REQUIRED';
    }

    if (metadata.preparation != null) {
      return 'PREPARATION_RECOVERY_REQUIRED';
    }

    if (metadata.operation !== null) {
      return 'OPERATION_RECOVERY_REQUIRED';
    }

    if (metadata.context.revision === '0') {
      return metadata.refresh === null ? 'CONTEXT_CONFIRMATION_REQUIRED' : 'RECOVERY_REQUIRED';
    }

    if (metadata.refresh !== null) {
      return now < Date.parse(metadata.refresh.expiresAt)
        ? 'RESTORATION_REQUIRED'
        : 'RECOVERY_REQUIRED';
    }

    return 'CONTEXT_AVAILABLE';
  }

  private inspectLogoutMetadata(
    now: number,
    inspection: StartupRevocationInspection | null,
  ): StartupReadiness {
    try {
      const current = this.storage.readLogout();

      if (current.kind !== 'AVAILABLE') {
        return 'RECOVERY_REQUIRED';
      }

      const metadata = parseBrowserLogoutMetadata(current.metadata);

      if (
        inspection !== null &&
        !this.restriction?.observeReconstructedLogout(inspection, metadata)
      ) {
        return 'RECOVERY_REQUIRED';
      }

      if (now >= Date.parse(metadata.context.expiresAt)) {
        return 'RECOVERY_REQUIRED';
      }

      // This is only a recovery-routing classification.
      // Refresh expiry cannot turn a logout marker into
      // ordinary restoration or authorize logout execution.
      if (metadata.preparation !== null) {
        return 'LOGOUT_PREPARATION_RECOVERY_REQUIRED';
      }

      if (metadata.operation !== null && now < Date.parse(metadata.operation.expiresAt)) {
        return 'LOGOUT_OPERATION_RECOVERY_REQUIRED';
      }

      return 'RECOVERY_REQUIRED';
    } catch {
      return 'RECOVERY_REQUIRED';
    }
  }
}
