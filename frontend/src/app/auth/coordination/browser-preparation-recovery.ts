import { firstValueFrom } from 'rxjs';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

import type {
  BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

import {
  BrowserAuthLock,
  type BrowserAuthLockResult,
} from './browser-auth-lock';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import {
  contextReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

type RecoveryApi = Pick<
  CoordinatedAuthApiService,
  'abandonmentStatus' | 'abandonPreparation'
>;

type EligibleKind =
  | 'EMAIL_LOGIN'
  | 'GOOGLE_CHALLENGE'
  | 'GOOGLE_LOGIN'
  | 'SESSION_REFRESH'
  | 'SESSION_RESTORE';

export type PreparationRecoveryResult =
  | Readonly<{ kind: 'NONE' }>
  | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
  | Readonly<{
      kind: 'ABANDONABLE';
      operationId: string;
      operationKind: EligibleKind;
      expiresAt: string;
    }>
  | Readonly<{
      kind: 'CANCELLED';
      operationId: string;
    }>;

type Candidate = Readonly<{
  metadata: BrowserCoordinationMetadata;
  operationId: string;
  operationKind: EligibleKind;
  expiresAt: string;
}>;

/**
 * Discovers an unconfirmed preparation without its operation
 * credential. Cancellation requires a separate explicit call.
 *
 * No session establishment, credential replay, metadata
 * deletion or replacement is performed here.
 */
export class BrowserPreparationRecovery {
  #candidate: Candidate | null = null;

  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly api: RecoveryApi,
    private readonly now: () => number = Date.now,
  ) {}

  discover(): Promise<
    BrowserAuthLockResult<PreparationRecoveryResult>
  > {
    return this.lock.run(async () => {
      this.#candidate = null;

      const metadata = this.eligibleMetadata();

      if (metadata === null) {
        return this.recoveryRequired();
      }

      const result = await firstValueFrom(
        this.api.abandonmentStatus(
          contextReference(metadata),
        ),
      );

      if (!this.matchesCurrent(metadata)) {
        return this.recoveryRequired();
      }

      if (result.outcome === 'NONE') {
        return Object.freeze({ kind: 'NONE' as const });
      }

      if (!this.withinLifetime(result.expiresAt)) {
        return this.recoveryRequired();
      }

      this.#candidate = Object.freeze({
        metadata,
        operationId: result.operationId,
        operationKind: result.kind,
        expiresAt: result.expiresAt,
      });

      return Object.freeze({
        kind: 'ABANDONABLE' as const,
        operationId: result.operationId,
        operationKind: result.kind,
        expiresAt: result.expiresAt,
      });
    });
  }

  cancel(
    operationId: string,
  ): Promise<
    BrowserAuthLockResult<PreparationRecoveryResult>
  > {
    return this.lock.run(async () => {
      const candidate = this.#candidate;

      // Consume the local approval before any server request.
      this.#candidate = null;

      if (
        candidate === null ||
        operationId !== candidate.operationId ||
        !this.matchesCurrent(candidate.metadata) ||
        !this.withinLifetime(candidate.expiresAt)
      ) {
        return this.recoveryRequired();
      }

      const reference = contextReference(candidate.metadata);

      const latest = await firstValueFrom(
        this.api.abandonmentStatus(reference),
      );

      if (
        latest.outcome !== 'ABANDONABLE' ||
        latest.operationId !== candidate.operationId ||
        latest.kind !== candidate.operationKind ||
        latest.expiresAt !== candidate.expiresAt ||
        !this.matchesCurrent(candidate.metadata) ||
        !this.withinLifetime(candidate.expiresAt)
      ) {
        return this.recoveryRequired();
      }

      const result = await firstValueFrom(
        this.api.abandonPreparation(
          reference,
          candidate.operationId,
        ),
      );

      if (
        result.cancelled !== true ||
        result.operationId !== candidate.operationId ||
        !this.matchesCurrent(candidate.metadata)
      ) {
        return this.recoveryRequired();
      }

      return Object.freeze({
        kind: 'CANCELLED' as const,
        operationId: candidate.operationId,
      });
    });
  }

  private eligibleMetadata():
    BrowserCoordinationMetadata | null {
    const current = this.storage.read();

    if (
      current.kind !== 'AVAILABLE' ||
      current.metadata.operation !== null ||
      current.metadata.preparation != null ||
      BigInt(current.metadata.context.revision) < 1n ||
      !this.withinLifetime(
        current.metadata.context.expiresAt,
      )
    ) {
      return null;
    }

    return current.metadata;
  }

  private matchesCurrent(
    expected: BrowserCoordinationMetadata,
  ): boolean {
    const current = this.eligibleMetadata();

    return current !== null &&
      sameBrowserMetadata(current, expected);
  }

  private withinLifetime(expiresAt: string): boolean {
    const now = this.now();

    return Number.isFinite(now) &&
      now < Date.parse(expiresAt);
  }

  private recoveryRequired(): PreparationRecoveryResult {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}
