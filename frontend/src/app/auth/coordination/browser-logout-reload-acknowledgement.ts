import { firstValueFrom } from 'rxjs';

import type { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import type { BrowserAuthLock, BrowserAuthLockResult } from './browser-auth-lock';

import type { BrowserCoordinationStorage } from './browser-coordination-storage';

import type { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

import {
  acceptAcknowledgedLogoutMetadata,
  acceptResolvedExpiredLogoutMetadata,
  assertCommittedLogoutExecutionMetadata,
  logoutOperationReference,
  sameBrowserLogoutMetadata,
  type BrowserCoordinationMetadata,
  type BrowserLogoutMetadata,
} from './browser-coordination-metadata.policy';

import { parseCoordinatedLogoutAcknowledgementResponse } from '../models/auth-response.validation';

/**
 * Read-only local state interface.
 *
 * Deliberately excludes authentication clearing,
 * adoption, restoration and credential mutation methods.
 */
export interface LogoutReloadAcknowledgementState {
  status(): string;
  account(): Readonly<{ id: string }> | null;
  getGeneration(): number;
  getSessionLifecycleId(): number | null;
  getServerSessionId(): string | null;
  getAccessToken(): string | null;
  getAccessTokenForLogout(): string | null;
}

type ReloadAcknowledgementApi =
  Pick<CoordinatedAuthApiService, 'acknowledgeLogout'> &
  Partial<Pick<CoordinatedAuthApiService,
    'recoverReloadedLogout' | 'resolveExpiredLogout'>>;

export type LogoutReloadAcknowledgementOutcome =
  | Readonly<{
      kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT';
      operationId: string;
      originalRevision: string;
      contextRevision: string;
    }>
  | Readonly<{
      kind: 'NOT_ELIGIBLE' | 'SUPERSEDED' | 'UNCONFIRMED';
    }>;


export type ExpiredLogoutDiscoveryOutcome =
  | Readonly<{
      kind: 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED';
      operationId: string;
      originalRevision: string;
      contextRevision: string;
    }>
  | Readonly<{
      kind: 'NOT_ELIGIBLE' | 'UNCONFIRMED';
    }>;

export type ExpiredLogoutResolutionOutcome =
  | Readonly<{
      kind: 'RESOLVED_EXPIRED_ANONYMOUS_CONTEXT';
      operationId: string;
      originalRevision: string;
      contextRevision: string;
    }>
  | Readonly<{
      kind: 'NOT_ELIGIBLE' | 'SUPERSEDED' | 'UNCONFIRMED';
    }>;

interface VerifiedExpiredLogoutResolution {
  readonly generation: number;
  readonly original: BrowserLogoutMetadata;
  readonly candidate: BrowserCoordinationMetadata;
  readonly response: Readonly<{
    operationId: string;
    contextRevision: string;
  }>;
}

interface VerifiedReloadAcknowledgement {
  readonly generation: number;
  readonly original: BrowserLogoutMetadata;
  readonly candidate: BrowserCoordinationMetadata;
  readonly response: ReturnType<typeof parseCoordinatedLogoutAcknowledgementResponse>;
}

function unconfirmed(): LogoutReloadAcknowledgementOutcome {
  return Object.freeze({ kind: 'UNCONFIRMED' });
}

function superseded(): LogoutReloadAcknowledgementOutcome {
  return Object.freeze({ kind: 'SUPERSEDED' });
}

/**
 * Explicit acknowledgement of an exact logout operation
 * in a reconstructed, credential-free anonymous instance.
 *
 * The backend independently accepts only committed or
 * already acknowledged operations with valid recovery proof.
 *
 * No local session identity is reconstructed.
 * No local authenticated session can be cleared.
 * No recovery restriction is released here.
 */
export class BrowserLogoutReloadAcknowledgement {
  #verified: VerifiedReloadAcknowledgement | null = null;
  #verifiedExpired: VerifiedExpiredLogoutResolution | null = null;

  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly api: ReloadAcknowledgementApi,
    private readonly now: () => number = Date.now,
    private readonly restriction?: BrowserRevocationRestriction,
  ) {}

  async run(
    state: LogoutReloadAcknowledgementState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
    isRuntimeCurrent: () => boolean = () => true,
    recoverPendingRevokedLogout: boolean = false,
  ): Promise<BrowserAuthLockResult<LogoutReloadAcknowledgementOutcome>> {
    // Fail closed if the runtime fence becomes inaccessible.
    const runtimeCurrent = (): boolean => {
      try {
        return isRuntimeCurrent() === true;
      } catch {
        return false;
      }
    };

    if (!runtimeCurrent()) {
      return Object.freeze({
        kind: 'COMPLETED',
        value: superseded(),
      });
    }

    let generation: number;

    try {
      generation = state.getGeneration();

      if (!this.isAnonymousAt(state, generation)) {
        return Object.freeze({
          kind: 'COMPLETED',
          value: Object.freeze({
            kind: 'NOT_ELIGIBLE',
          }),
        });
      }
    } catch {
      return Object.freeze({
        kind: 'UNCONFIRMED',
      });
    }

    return this.lock.run(async (): Promise<LogoutReloadAcknowledgementOutcome> => {
      try {
        if (!runtimeCurrent() || !this.isAnonymousAt(state, generation)) {
          return superseded();
        }

        const retained = this.#verified;

        if (
          retained !== null &&
          retained.generation === generation &&
          retained.response.operationId === expectedOperationId &&
          retained.response.originalRevision === expectedOriginalRevision
        ) {
          return this.completeVerified(state, retained, true, runtimeCurrent);
        }

        const stored = this.storage.readLogout();

        if (stored.kind !== 'AVAILABLE') {
          return unconfirmed();
        }

        const original = stored.metadata;

        if (
          original.preparation !== null ||
          original.operation === null ||
          original.operation.id !== expectedOperationId ||
          original.context.revision !== expectedOriginalRevision
        ) {
          return unconfirmed();
        }

        this.requireCurrent(state, generation, original, runtimeCurrent);

        // Restricted execution is permitted only for an
        // explicit pending revoked-logout recovery.
        // The backend must independently prove revocation
        // and exact retained-cookie ownership.
        if (recoverPendingRevokedLogout) {
          const refresh = original.refresh;
          const now = this.now();

          if (
            refresh === null ||
            !Number.isFinite(now) ||
            !Number.isFinite(Date.parse(refresh.expiresAt)) ||
            now >= Date.parse(refresh.expiresAt) ||
            typeof this.api.recoverReloadedLogout !== 'function'
          ) {
            return unconfirmed();
          }

          const committed = await firstValueFrom(
            this.api.recoverReloadedLogout(
              logoutOperationReference(original),
              refresh.slot,
              expectedOperationId,
            ),
          );

          this.requireCurrent(
            state,
            generation,
            original,
            runtimeCurrent,
          );

          assertCommittedLogoutExecutionMetadata(
            original,
            committed,
          );
        }

        // A previous status response is not required
        // for explicit acknowledgement replay. The backend
        // is authoritative and must reject a pending logout.
        const rawResponse = await firstValueFrom(
          this.api.acknowledgeLogout(logoutOperationReference(original), expectedOperationId),
        );

        const response = parseCoordinatedLogoutAcknowledgementResponse(
          rawResponse,
          expectedOperationId,
          expectedOriginalRevision,
        );

        const candidate = acceptAcknowledgedLogoutMetadata(original, response);

        this.requireCurrent(state, generation, original, runtimeCurrent);

        const verified = Object.freeze({
          generation,
          original,
          candidate,
          response,
        });

        // Keep only one non-secret verified receipt.
        this.#verified = verified;

        if (this.storage.acknowledgeLogout(original, response) !== 'SAVED') {
          return runtimeCurrent() && this.isAnonymousAt(state, generation)
            ? unconfirmed()
            : superseded();
        }

        return this.completeVerified(state, verified, false, runtimeCurrent);
      } catch {
        return runtimeCurrent() && this.isAnonymousAt(state, generation)
          ? unconfirmed()
          : superseded();
      }
    });
  }


  /**
   * Read-only discovery of an eligible expired logout.
   *
   * Neither normal status nor expired operation credentials
   * are used by this classification.
   */
  inspectExpired(): Promise<BrowserAuthLockResult<ExpiredLogoutDiscoveryOutcome>> {
    return this.lock.run(async (): Promise<ExpiredLogoutDiscoveryOutcome> => {
      try {
        const retained = this.#verifiedExpired;
        const stored = this.storage.readLogout();

        const original = retained !== null
          ? retained.original
          : stored.kind === 'AVAILABLE'
            ? stored.metadata
            : null;

        if (
          original === null ||
          original.operation === null ||
          !this.expiredResolutionEligible(original) ||
          !this.restriction?.ownsReconstructedLogout(original)
        ) {
          return Object.freeze({ kind: 'NOT_ELIGIBLE' });
        }

        const originalMatches =
          stored.kind === 'AVAILABLE' &&
          sameBrowserLogoutMetadata(stored.metadata, original);

        const candidateMatches =
          retained !== null &&
          this.matchesExpiredCandidate(retained);

        if (!originalMatches && !candidateMatches) {
          return Object.freeze({ kind: 'UNCONFIRMED' });
        }

        return Object.freeze({
          kind: 'EXPIRED_LOGOUT_RESOLUTION_REQUIRED',
          operationId: original.operation.id,
          originalRevision: original.context.revision,
          contextRevision: original.context.revision,
        });
      } catch {
        return Object.freeze({ kind: 'UNCONFIRMED' });
      }
    });
  }

  /**
   * Explicit expired logout resolution for an exact,
   * credential-free reconstructed browser instance.
   *
   * No normal execution, acknowledgement, restoration
   * or local authenticated-session clearing.
   */
  async resolveExpired(
    state: LogoutReloadAcknowledgementState,
    expectedOperationId: string,
    expectedOriginalRevision: string,
    isRuntimeCurrent: () => boolean,
  ): Promise<BrowserAuthLockResult<ExpiredLogoutResolutionOutcome>> {
    const runtimeCurrent = (): boolean => {
      try {
        return isRuntimeCurrent() === true;
      } catch {
        return false;
      }
    };

    const unconfirmed = (): ExpiredLogoutResolutionOutcome =>
      Object.freeze({ kind: 'UNCONFIRMED' });

    const superseded = (): ExpiredLogoutResolutionOutcome =>
      Object.freeze({ kind: 'SUPERSEDED' });

    let generation: number;

    try {
      generation = state.getGeneration();
    } catch {
      return Object.freeze({ kind: 'UNCONFIRMED' });
    }

    if (!runtimeCurrent()) {
      return Object.freeze({
        kind: 'COMPLETED',
        value: superseded(),
      });
    }

    if (!this.isAnonymousAt(state, generation)) {
      return Object.freeze({
        kind: 'COMPLETED',
        value: Object.freeze({ kind: 'NOT_ELIGIBLE' }),
      });
    }

    const current = (): boolean =>
      runtimeCurrent() && this.isAnonymousAt(state, generation);

    return this.lock.run(async (): Promise<ExpiredLogoutResolutionOutcome> => {
      try {
        if (!current()) {
          return superseded();
        }

        const retained = this.#verifiedExpired;
        const stored = this.storage.readLogout();

        const original = retained !== null
          ? retained.original
          : stored.kind === 'AVAILABLE'
            ? stored.metadata
            : null;

        if (
          original === null ||
          original.operation === null ||
          original.operation.id !== expectedOperationId ||
          original.context.revision !== expectedOriginalRevision ||
          !this.expiredResolutionEligible(original) ||
          !this.restriction?.ownsReconstructedLogout(original)
        ) {
          return unconfirmed();
        }

        const matchesOriginal = (): boolean => {
          const latest = this.storage.readLogout();

          return (
            latest.kind === 'AVAILABLE' &&
            sameBrowserLogoutMetadata(latest.metadata, original)
          );
        };

        let verified: VerifiedExpiredLogoutResolution;

        if (retained !== null) {
          if (retained.generation !== generation) {
            return superseded();
          }

          verified = retained;
        } else {
          if (
            !matchesOriginal() ||
            typeof this.api.resolveExpiredLogout !== 'function'
          ) {
            return unconfirmed();
          }

          const rawResponse = await firstValueFrom(
            this.api.resolveExpiredLogout(
              logoutOperationReference(original),
              original.refresh.slot,
              expectedOperationId,
            ),
          );

          if (!current()) {
            return superseded();
          }

          if (
            !matchesOriginal() ||
            !this.restriction.ownsReconstructedLogout(original)
          ) {
            return unconfirmed();
          }

          const candidate = acceptResolvedExpiredLogoutMetadata(
            original,
            rawResponse,
            this.now(),
          );

          verified = Object.freeze({
            generation,
            original,
            candidate,
            response: Object.freeze({
              operationId: expectedOperationId,
              contextRevision: candidate.context.revision,
            }),
          });

          // Keep a bounded non-secret receipt before the
          // potentially uncertain browser storage write.
          this.#verifiedExpired = verified;
        }

        if (
          !current() ||
          this.#verifiedExpired !== verified ||
          !this.expiredResolutionEligible(original) ||
          !this.restriction.ownsReconstructedLogout(original)
        ) {
          return unconfirmed();
        }

        if (!this.matchesExpiredCandidate(verified)) {
          if (!matchesOriginal()) {
            return unconfirmed();
          }

          if (
            this.storage.resolveExpiredLogout(
              original,
              verified.response,
              this.now(),
            ) !== 'SAVED'
          ) {
            // Retain proof for explicit retry. Never infer
            // that an uncertain write has rolled back.
            return current() ? unconfirmed() : superseded();
          }
        }

        if (!current()) {
          return superseded();
        }

        if (
          this.#verifiedExpired !== verified ||
          !this.expiredResolutionEligible(original) ||
          !this.matchesExpiredCandidate(verified) ||
          !this.restriction.ownsReconstructedLogout(original)
        ) {
          return unconfirmed();
        }

        if (!this.restriction.releaseReconstructedLogout(original)) {
          return unconfirmed();
        }

        this.#verifiedExpired = null;

        return Object.freeze({
          kind: 'RESOLVED_EXPIRED_ANONYMOUS_CONTEXT',
          operationId: verified.response.operationId,
          originalRevision: original.context.revision,
          contextRevision: verified.response.contextRevision,
        });
      } catch {
        return current() ? unconfirmed() : superseded();
      }
    });
  }

  private expiredResolutionEligible(metadata: BrowserLogoutMetadata): boolean {
    const now = this.now();

    return (
      Number.isSafeInteger(now) &&
      now >= 0 &&
      metadata.preparation === null &&
      metadata.operation !== null &&
      now >= Date.parse(metadata.operation.expiresAt) &&
      now < Date.parse(metadata.context.expiresAt) &&
      now < Date.parse(metadata.refresh.expiresAt)
    );
  }

  private matchesExpiredCandidate(
    verified: VerifiedExpiredLogoutResolution,
  ): boolean {
    const final = this.storage.read();

    return (
      final.kind === 'AVAILABLE' &&
      JSON.stringify(final.metadata) ===
        JSON.stringify(verified.candidate)
    );
  }

  private completeVerified(
    state: LogoutReloadAcknowledgementState,
    verified: VerifiedReloadAcknowledgement,
    allowExplicitPersistenceRetry: boolean,
    runtimeCurrent: () => boolean,
  ): LogoutReloadAcknowledgementOutcome {
    if (
      this.#verified !== verified ||
      !runtimeCurrent() ||
      !this.isAnonymousAt(state, verified.generation)
    ) {
      return superseded();
    }

    const matchesCandidate = (): boolean => {
      const final = this.storage.read();

      return (
        final.kind === 'AVAILABLE' &&
        JSON.stringify(final.metadata) === JSON.stringify(verified.candidate)
      );
    };

    if (!matchesCandidate()) {
      if (!allowExplicitPersistenceRetry) {
        return unconfirmed();
      }

      // Retry local persistence only against the untouched
      // original marker. No additional backend mutation.
      this.requireCurrent(state, verified.generation, verified.original, runtimeCurrent);

      if (
        this.storage.acknowledgeLogout(verified.original, verified.response) !== 'SAVED' ||
        !matchesCandidate()
      ) {
        return unconfirmed();
      }
    }

    if (!runtimeCurrent() || !this.isAnonymousAt(state, verified.generation)) {
      return superseded();
    }

    this.restriction?.releaseReconstructedLogout(verified.original);

    // This is a metadata acknowledgement only.
    // It is deliberately not LOGGED_OUT or AUTHENTICATED.

    return Object.freeze({
      kind: 'ACKNOWLEDGED_ANONYMOUS_CONTEXT',
      operationId: verified.response.operationId,
      originalRevision: verified.response.originalRevision,
      contextRevision: verified.response.contextRevision,
    });
  }

  private isAnonymousAt(state: LogoutReloadAcknowledgementState, generation: number): boolean {
    try {
      return (
        Number.isSafeInteger(generation) &&
        generation >= 0 &&
        state.getGeneration() === generation &&
        state.status() === 'ANONYMOUS' &&
        state.account() === null &&
        state.getSessionLifecycleId() === null &&
        state.getServerSessionId() === null &&
        state.getAccessToken() === null &&
        state.getAccessTokenForLogout() === null
      );
    } catch {
      return false;
    }
  }

  private requireCurrent(
    state: LogoutReloadAcknowledgementState,
    generation: number,
    expected: BrowserLogoutMetadata,
    runtimeCurrent: () => boolean,
  ): void {
    const stored = this.storage.readLogout();
    const now = this.now();

    if (
      !runtimeCurrent() ||
      !this.isAnonymousAt(state, generation) ||
      stored.kind !== 'AVAILABLE' ||
      !sameBrowserLogoutMetadata(stored.metadata, expected) ||
      expected.operation === null ||
      !Number.isFinite(now) ||
      now < 0 ||
      now >= Date.parse(expected.context.expiresAt) ||
      now >= Date.parse(expected.operation.expiresAt)
    ) {
      throw new Error('Reload logout acknowledgement is unconfirmed.');
    }
  }
}
