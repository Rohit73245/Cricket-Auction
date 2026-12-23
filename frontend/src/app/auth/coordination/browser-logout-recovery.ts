import { BrowserRevocationRestriction } from './browser-revocation-restriction.service';

import { firstValueFrom } from 'rxjs';

import type { BrowserAuthLock, BrowserAuthLockResult } from './browser-auth-lock';

import type { BrowserCoordinationStorage } from './browser-coordination-storage';

import type { CoordinatedAuthApiService } from '../services/coordinated-auth-api.service';

import {
  parseCoordinatedPreparationStatusResponse,
  parseCoordinatedPreparationCancellationResponse,
} from '../models/auth-response.validation';

import {
  acceptCancelledLogoutPreparationMetadata,
  logoutOperationReference,
  readLogoutStatusMetadata,
  sameBrowserLogoutMetadata,
  type BrowserLogoutMetadata,
  type BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

type LogoutRecoveryApi = Pick<
  CoordinatedAuthApiService,
  'logoutPreparationStatus' | 'cancelLogoutPreparation' | 'logoutStatus'
>;

export type BrowserLogoutRecoveryOutcome =
  | Readonly<{
      kind: 'NO_LOCAL_LOGOUT' | 'UNCONFIRMED';
    }>
  | Readonly<{
      kind: 'PREPARATION_ABANDONABLE';
      requestId: string;
      operationId: string;
      expiresAt: string;
    }>
  | Readonly<{
      kind: 'PREPARATION_NOT_RECORDED' | 'PREPARATION_CANCELLED';
      requestId: string;
    }>
  | Readonly<{
      kind: 'PENDING' | 'LOGOUT_COMMITTED';
      operationId: string;
      originalRevision: string;
      contextRevision: string;
    }>
  | Readonly<{
      kind: 'CANCELLATION_CONFIRMED';
      requestId: string;
    }>;

interface VerifiedLogoutCancellation {
  readonly original: BrowserLogoutMetadata;
  readonly candidate: BrowserCoordinationMetadata;
  readonly response: ReturnType<typeof parseCoordinatedPreparationCancellationResponse>;
}

function unconfirmed(): BrowserLogoutRecoveryOutcome {
  return Object.freeze({ kind: 'UNCONFIRMED' });
}

/**
 * Internal interrupted logout discovery and explicit
 * preparation cancellation.
 *
 * No automatic operation execution, acknowledgement,
 * credential issuance or local authentication clearing.
 *
 * NO_LOCAL_LOGOUT describes local metadata only. It does
 * not establish server-side logout or session validity.
 */
export class BrowserLogoutRecovery {
  // Private, bounded, application-instance-only proof.
  // Never contains access or refresh credentials.
  #verifiedCancellation: VerifiedLogoutCancellation | null = null;

  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly api: LogoutRecoveryApi,
    private readonly now: () => number = Date.now,
    private readonly restriction = new BrowserRevocationRestriction(),
  ) {}

  inspect(): Promise<BrowserAuthLockResult<BrowserLogoutRecoveryOutcome>> {
    return this.lock.run(async (): Promise<BrowserLogoutRecoveryOutcome> => {
      try {
        const stored = this.storage.readLogout();

        if (stored.kind === 'EMPTY') {
          return Object.freeze({
            kind: 'NO_LOCAL_LOGOUT',
          });
        }

        if (stored.kind === 'INVALID') {
          const ordinary = this.storage.read();

          return ordinary.kind === 'AVAILABLE'
            ? Object.freeze({
                kind: 'NO_LOCAL_LOGOUT',
              })
            : unconfirmed();
        }

        if (stored.kind !== 'AVAILABLE') {
          return unconfirmed();
        }

        const original = stored.metadata;

        this.requireCurrent(original);

        if (original.preparation !== null) {
          const requestId = original.preparation.requestId;

          const response = await firstValueFrom(
            this.api.logoutPreparationStatus(this.contextReference(original), requestId),
          );

          this.requireCurrent(original);

          const result = parseCoordinatedPreparationStatusResponse(response, requestId);

          switch (result.outcome) {
            case 'ABANDONABLE':
              if (result.operationId === requestId) {
                return unconfirmed();
              }

              return Object.freeze({
                kind: 'PREPARATION_ABANDONABLE',
                requestId,
                operationId: result.operationId,
                expiresAt: result.expiresAt,
              });

            case 'NOT_RECORDED':
              return Object.freeze({
                kind: 'PREPARATION_NOT_RECORDED',
                requestId,
              });

            case 'CANCELLED':
              return Object.freeze({
                kind: 'PREPARATION_CANCELLED',
                requestId,
              });
          }
        }

        if (original.operation === null) {
          return unconfirmed();
        }

        const operationId = original.operation.id;

        const response = await firstValueFrom(
          this.api.logoutStatus(logoutOperationReference(original), operationId),
        );

        this.requireCurrent(original);

        const outcome = readLogoutStatusMetadata(original, response);

        return Object.freeze({
          kind: outcome,
          operationId,
          originalRevision: original.context.revision,
          contextRevision: response.contextRevision,
        });
      } catch {
        return unconfirmed();
      }
    });
  }

  /**
   * Explicit cancellation targets a particular durable
   * preparation request, not an arbitrary current request.
   *
   * Status alone never authorizes marker removal.
   */
  cancelPreparation(
    expectedRequestId: string,
  ): Promise<BrowserAuthLockResult<BrowserLogoutRecoveryOutcome>> {
    return this.lock.run(async (): Promise<BrowserLogoutRecoveryOutcome> => {
      try {
        const previous = this.#verifiedCancellation;

        // Explicit retry may recover a previously verified
        // cancellation without another backend mutation.
        if (previous !== null && previous.response.requestId === expectedRequestId) {
          return this.finalizeVerifiedCancellation(previous, true);
        }

        const stored = this.storage.readLogout();

        if (stored.kind !== 'AVAILABLE') {
          return unconfirmed();
        }

        const original = stored.metadata;

        if (
          original.preparation === null ||
          original.operation !== null ||
          original.preparation.requestId !== expectedRequestId
        ) {
          return unconfirmed();
        }

        this.requireCurrent(original);

        const reference = this.contextReference(original);

        const rawStatus = await firstValueFrom(
          this.api.logoutPreparationStatus(reference, expectedRequestId),
        );

        this.requireCurrent(original);

        const status = parseCoordinatedPreparationStatusResponse(rawStatus, expectedRequestId);

        if (status.outcome === 'ABANDONABLE' && status.operationId === expectedRequestId) {
          return unconfirmed();
        }

        // Even NOT_RECORDED or CANCELLED requires
        // exact cancellation confirmation.
        const rawCancellation = await firstValueFrom(
          this.api.cancelLogoutPreparation(reference, expectedRequestId),
        );

        this.requireCurrent(original);

        const response = parseCoordinatedPreparationCancellationResponse(
          rawCancellation,
          expectedRequestId,
        );

        const candidate = acceptCancelledLogoutPreparationMetadata(original, response);

        // Preserve authoritative evidence before the local
        // write. The write or its confirming read may fail
        // after the stable snapshot actually became durable.
        const verified: VerifiedLogoutCancellation = Object.freeze({
          original,
          candidate,
          response,
        });

        this.#verifiedCancellation = verified;

        if (this.storage.cancelLogoutPreparation(original, response) !== 'SAVED') {
          return unconfirmed();
        }

        return this.finalizeVerifiedCancellation(verified, false);
      } catch {
        return unconfirmed();
      }
    });
  }

  private finalizeVerifiedCancellation(
    verified: VerifiedLogoutCancellation,
    allowExplicitPersistenceRetry: boolean,
  ): BrowserLogoutRecoveryOutcome {
    if (this.#verifiedCancellation !== verified) {
      return unconfirmed();
    }

    const { original, candidate, response } = verified;

    const matchesCandidate = (): boolean => {
      const final = this.storage.read();

      return (
        final.kind === 'AVAILABLE' && JSON.stringify(final.metadata) === JSON.stringify(candidate)
      );
    };

    if (!matchesCandidate()) {
      if (!allowExplicitPersistenceRetry) {
        return unconfirmed();
      }

      // Only retry a local write against the exact original
      // marker. Newer or unrelated metadata cannot be changed.
      this.requireCurrent(original);

      if (
        this.storage.cancelLogoutPreparation(original, response) !== 'SAVED' ||
        !matchesCandidate()
      ) {
        return unconfirmed();
      }
    }

    // Release only the exact cancelled preparation owner.
    // Another recovery owner remains independently restricted.
    this.restriction.releaseCancelledPreparation(
      response.requestId,
      original.context.slot,
      original.context.revision,
    );

    this.restriction.releaseReconstructedLogout(original);

    return Object.freeze({
      kind: 'CANCELLATION_CONFIRMED',
      requestId: response.requestId,
    });
  }

  private contextReference(metadata: BrowserLogoutMetadata) {
    return Object.freeze({
      contextSlot: metadata.context.slot,
      contextRevision: metadata.context.revision,
    });
  }

  private requireCurrent(expected: BrowserLogoutMetadata): void {
    const stored = this.storage.readLogout();
    const now = this.now();

    if (
      stored.kind !== 'AVAILABLE' ||
      !sameBrowserLogoutMetadata(expected, stored.metadata) ||
      !Number.isFinite(now) ||
      now >= Date.parse(expected.context.expiresAt) ||
      (expected.operation !== null && now >= Date.parse(expected.operation.expiresAt))
    ) {
      throw new Error('Logout recovery is unconfirmed.');
    }
  }
}
