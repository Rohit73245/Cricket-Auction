import { Injectable, computed, inject, signal } from '@angular/core';

import { BrowserAuthCoordinationService } from './browser-auth-coordination.service';

import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import type { StartupReadiness } from './browser-startup-readiness';

import type { BrowserLogoutRecoveryOutcome } from './browser-logout-recovery';
import type { ExpiredLogoutDiscoveryOutcome } from './browser-logout-reload-acknowledgement';

export type CoordinatedStartupOutcome =
  StartupReadiness | 'UNAVAILABLE' | 'BUSY' | 'UNCONFIRMED' | 'SUPERSEDED';

export type CoordinatedLogoutStartupRecoveryOutcome =
  | BrowserLogoutRecoveryOutcome
  | Extract<ExpiredLogoutDiscoveryOutcome, {
      kind: 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED';
    }>
  | Readonly<{
      kind: 'NOT_APPLICABLE' | 'UNAVAILABLE' | 'BUSY' | 'SUPERSEDED';
    }>;

export type CoordinatedStartupStatus = 'NOT_STARTED' | 'RUNNING' | 'COMPLETED';

const READINESS: readonly StartupReadiness[] = [
  'CONTEXT_REQUIRED',
  'CONTEXT_CONFIRMATION_REQUIRED',
  'CONTEXT_AVAILABLE',
  'RESTORATION_REQUIRED',
  'PREPARATION_RECOVERY_REQUIRED',
  'OPERATION_RECOVERY_REQUIRED',
  'LOGOUT_PREPARATION_RECOVERY_REQUIRED',
  'LOGOUT_OPERATION_RECOVERY_REQUIRED',
  'RECOVERY_REQUIRED',
];

/**
 * Isolated, read-only coordinated startup orchestration.
 *
 * Readiness is not authentication or mutation authorization.
 * No legacy fallback, credential adoption or automatic replay.
 */
@Injectable({ providedIn: 'root' })
export class CoordinatedAuthStartupService {
  readonly #restriction = inject(BrowserRevocationRestriction);

  readonly #coordination = inject(BrowserAuthCoordinationService);

  readonly #status = signal<CoordinatedStartupStatus>('NOT_STARTED');

  readonly status = this.#status.asReadonly();

  readonly #result = signal<CoordinatedStartupOutcome | null>(null);

  readonly #resultRevision = signal<bigint | null>(null);

  /**
   * Readiness is valid only for its verified runtime revision.
   * Notifications invalidate assumptions without authorizing
   * authentication or triggering recovery.
   */
  readonly result = computed<CoordinatedStartupOutcome | null>(() => {
    const result = this.#result();
    const revision = this.#resultRevision();

    if (
      result !== null &&
      revision !== null &&
      this.#coordination.invalidationRevision() !== revision
    ) {
      return 'SUPERSEDED';
    }

    return result;
  });

  #operation: Promise<CoordinatedStartupOutcome> | null = null;

  #reinspection: Promise<CoordinatedStartupOutcome> | null = null;

  initialize(): Promise<CoordinatedStartupOutcome> {
    if (this.#operation !== null) {
      return this.#operation;
    }

    const operation = this.runInspection();

    this.#operation = operation;
    return operation;
  }

  /**
   * Explicit fresh read-only inspection.
   * No notification automatically invokes this method.
   */
  reinspect(): Promise<CoordinatedStartupOutcome> {
    if (this.#reinspection !== null) {
      return this.#reinspection;
    }

    if (this.#operation === null) {
      return this.initialize();
    }

    if (this.#status() === 'RUNNING') {
      return this.#operation;
    }

    const operation: Promise<CoordinatedStartupOutcome> = this.runInspection().then((outcome) => {
      if (this.#reinspection === operation) {
        this.#reinspection = null;
      }

      return outcome;
    });

    this.#reinspection = operation;

    return operation;
  }

  /**
   * Publish a verified read-only reinspection result.
   *
   * Only the previously confirmed, invalidated startup
   * boundary may be replaced. Pending or unconfirmed
   * initial startup recovery remains restricted.
   *
   * Internal caller must retain the shared browser lock.
   */
  confirmAuthoritativeReinspection(
    revision: bigint,
    readiness: 'CONTEXT_AVAILABLE' | 'RESTORATION_REQUIRED',
    allowCurrent = false,
  ): boolean {
    if (
      this.#status() !== 'COMPLETED' ||
      this.#reinspection !== null ||
      this.#resultRevision() === null ||
      (readiness !== 'CONTEXT_AVAILABLE' && readiness !== 'RESTORATION_REQUIRED')
    ) {
      return false;
    }

    const previous = this.#result();

    if (
      previous !== 'CONTEXT_REQUIRED' &&
      previous !== 'CONTEXT_CONFIRMATION_REQUIRED' &&
      previous !== 'CONTEXT_AVAILABLE' &&
      previous !== 'RESTORATION_REQUIRED'
    ) {
      return false;
    }

    try {
      if (
        !this.#coordination.isAvailable() ||
        !this.#coordination.isCurrent(revision) ||
        !(
          this.#restriction.confirmInvalidatedStartup(revision) ||
          (allowCurrent &&
            this.#restriction.canInspectCurrentStartup() &&
            this.#resultRevision() === revision)
        )
      ) {
        return false;
      }

      this.#resultRevision.set(revision);
      this.#result.set(readiness);

      return true;
    } catch {
      return false;
    }
  }

  private runInspection(): Promise<CoordinatedStartupOutcome> {
    // Establish the fail-closed boundary synchronously.
    // Runtime availability and lock acquisition may fail
    // before the lower-level inspection begins.
    //
    // Only the subsequent lock-held metadata inspection
    // may replace and confirm this startup fence.
    this.#restriction.beginStartupInspection(() => this.#coordination.invalidationRevision());

    this.#resultRevision.set(null);
    this.#result.set(null);
    this.#status.set('RUNNING');

    let capturedRevision: bigint | null = null;

    return Promise.resolve()
      .then(() => {
        capturedRevision = this.#coordination.invalidationRevision();

        return this.inspect(capturedRevision);
      })
      .catch((): CoordinatedStartupOutcome => 'UNCONFIRMED')
      .then((outcome) => {
        let result = outcome;
        let confirmedRevision: bigint | null = null;

        // Recheck immediately before publishing readiness.
        if (READINESS.includes(outcome as StartupReadiness)) {
          try {
            if (
              capturedRevision === null ||
              this.#coordination.invalidationRevision() !== capturedRevision ||
              !this.#coordination.isCurrent(capturedRevision)
            ) {
              result = 'SUPERSEDED';
            } else {
              confirmedRevision = capturedRevision;
            }
          } catch {
            result = 'UNCONFIRMED';
          }
        }

        this.#resultRevision.set(confirmedRevision);
        this.#result.set(result);
        this.#status.set('COMPLETED');

        return result;
      });
  }

  private async inspect(revision: bigint): Promise<CoordinatedStartupOutcome> {
    if (!this.#coordination.isAvailable()) {
      return 'UNAVAILABLE';
    }

    if (!this.#coordination.isCurrent(revision)) {
      return 'SUPERSEDED';
    }

    const result = await this.#coordination.inspectStartup();

    if (!this.#coordination.isCurrent(revision)) {
      return 'SUPERSEDED';
    }

    switch (result?.kind) {
      case 'BUSY':
      case 'UNAVAILABLE':
      case 'UNCONFIRMED':
        return result.kind;

      case 'COMPLETED':
        return READINESS.includes(result.value) ? result.value : 'UNCONFIRMED';

      default:
        return 'UNCONFIRMED';
    }
  }

  /**
   * Explicit interrupted logout discovery after startup or reload.
   *
   * Cached startup readiness is not authority. Every request
   * obtains a fresh lock-held classification and authoritative
   * recovery status using the existing cookie-bound API.
   *
   * This method cannot execute, cancel, acknowledge, restore,
   * adopt or clear any session.
   */
  async inspectLogoutRecovery(): Promise<CoordinatedLogoutStartupRecoveryOutcome> {
    const unconfirmed = () => Object.freeze({ kind: 'UNCONFIRMED' as const });

    const superseded = () => Object.freeze({ kind: 'SUPERSEDED' as const });

    try {
      if (!this.#coordination.isAvailable()) {
        return Object.freeze({
          kind: 'UNAVAILABLE' as const,
        });
      }

      const revision = this.#coordination.invalidationRevision();

      const current = (): boolean =>
        this.#coordination.isAvailable() && this.#coordination.isCurrent(revision);

      if (!current()) {
        return superseded();
      }

      // Do not reuse a previously cached startup result.
      const readiness = await this.#coordination.inspectStartup();

      if (!current()) {
        return superseded();
      }

      switch (readiness.kind) {
        case 'BUSY':
        case 'UNAVAILABLE':
        case 'UNCONFIRMED':
          return Object.freeze({
            kind: readiness.kind,
          });

        case 'COMPLETED':
          break;

        default:
          return unconfirmed();
      }


      // Expired markers remain restricted at ordinary startup.
      // Only explicit recovery requests classify this separate
      // path. Also allow discovery of a retained verified receipt
      // after an uncertain but completed local persistence write.
      if (
        readiness.value === 'RECOVERY_REQUIRED' ||
        (
          readiness.value === 'CONTEXT_AVAILABLE' &&
          this.#restriction.required()
        )
      ) {
        const expired =
          await this.#coordination.inspectExpiredCoordinatedLogout();

        if (!current()) {
          return superseded();
        }

        switch (expired.kind) {
          case 'BUSY':
          case 'UNAVAILABLE':
          case 'UNCONFIRMED':
            return Object.freeze({
              kind: expired.kind,
            });

          case 'COMPLETED':
            if (
              expired.value.kind ===
                'EXPIRED_LOGOUT_RESOLUTION_REQUIRED'
            ) {
              return expired.value;
            }

            if (expired.value.kind !== 'NOT_ELIGIBLE') {
              return unconfirmed();
            }

            // No eligible expired recovery. A stable snapshot
            // may still belong to an independent recovery owner.
            break;

          default:
            return unconfirmed();
        }
      }

      const preparation = readiness.value === 'LOGOUT_PREPARATION_RECOVERY_REQUIRED';

      const operation = readiness.value === 'LOGOUT_OPERATION_RECOVERY_REQUIRED';

      if (!preparation && !operation) {
        switch (readiness.value) {
          case 'CONTEXT_REQUIRED':
          case 'CONTEXT_CONFIRMATION_REQUIRED':
          case 'CONTEXT_AVAILABLE':
          case 'RESTORATION_REQUIRED':
          case 'PREPARATION_RECOVERY_REQUIRED':
          case 'OPERATION_RECOVERY_REQUIRED':
            // This is a routing result only. It does not
            // confirm logout or release any restriction.
            return Object.freeze({
              kind: 'NOT_APPLICABLE' as const,
            });

          default:
            return unconfirmed();
        }
      }

      if (!current()) {
        return superseded();
      }

      const recovery = await this.#coordination.inspectCoordinatedLogout();

      if (!current()) {
        return superseded();
      }

      switch (recovery.kind) {
        case 'BUSY':
        case 'UNAVAILABLE':
        case 'UNCONFIRMED':
          return Object.freeze({
            kind: recovery.kind,
          });

        case 'COMPLETED':
          break;

        default:
          return unconfirmed();
      }

      const value = recovery.value;

      // Preserve the exact recovery kind. Incompatible
      // classifications indicate changed or uncertain state.
      switch (value.kind) {
        case 'PREPARATION_ABANDONABLE':
          return preparation
            ? Object.freeze({
                kind: value.kind,
                requestId: value.requestId,
                operationId: value.operationId,
                expiresAt: value.expiresAt,
              })
            : unconfirmed();

        case 'PREPARATION_NOT_RECORDED':
        case 'PREPARATION_CANCELLED':
          return preparation
            ? Object.freeze({
                kind: value.kind,
                requestId: value.requestId,
              })
            : unconfirmed();

        case 'PENDING':
        case 'LOGOUT_COMMITTED':
          return operation
            ? Object.freeze({
                kind: value.kind,
                operationId: value.operationId,
                originalRevision: value.originalRevision,
                contextRevision: value.contextRevision,
              })
            : unconfirmed();

        default:
          // NO_LOCAL_LOGOUT is not confirmation.
          // A mutation outcome cannot originate from inspection.
          return unconfirmed();
      }
    } catch {
      return unconfirmed();
    }
  }

  start(): void {
    void this.initialize();
  }
}
