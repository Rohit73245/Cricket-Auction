import { firstValueFrom } from 'rxjs';

import type {
  CoordinatedAuthApiService,
} from '../services/coordinated-auth-api.service';

import {
  BrowserAuthLock,
  type BrowserAuthLockResult,
} from './browser-auth-lock';

import type {
  BrowserAuthNotification,
} from './browser-auth-notification';

import {
  BrowserCoordinationStorage,
} from './browser-coordination-storage';

import type {
  BrowserCoordinationMetadata,
  BrowserPreparationKind,
} from './browser-coordination-metadata.policy';

import {
  beginDurablePreparationMetadata,
  acceptDurablePreparationMetadata,
  acceptDurableCancellationMetadata,
  assertOperationConfirmation,
  contextReference,
  operationReference,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

import {
  parseBrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

type PreparationApi = Pick<
  CoordinatedAuthApiService,
  | 'prepareDurableOperation'
  | 'confirmOperation'
  | 'preparationStatus'
  | 'cancelPreparationRequest'
>;

export type DurablePreparationResult =
  | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
  | Readonly<{
      kind: 'OPERATION_CONFIRMED';
      metadata: BrowserCoordinationMetadata;
    }>
  | Readonly<{
      kind: 'PREPARATION_STATUS';
      requestId: string;
      outcome:
        | 'NOT_RECORDED'
        | 'ABANDONABLE'
        | 'CANCELLED';
    }>
  | Readonly<{
      kind: 'CANCELLED';
      requestId: string;
    }>;

/**
 * Coordinates preparation only.
 * Never executes an authentication operation.
 */
export class BrowserDurablePreparation {
  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly notification: Pick<
      BrowserAuthNotification, 'publish'
    >,
    private readonly api: PreparationApi,
    private readonly newRequestId: () => string =
      () => crypto.randomUUID(),
    private readonly now: () => number = Date.now,
  ) {}

  prepare(
    kind: BrowserPreparationKind,
  ): Promise<BrowserAuthLockResult<DurablePreparationResult>> {
    return this.prepareAndExecute(
      kind,
      async metadata => Object.freeze({
        kind: 'OPERATION_CONFIRMED' as const,
        metadata,
      }),
    );
  }

  /**
   * Retains the same exclusive lock through preparation
   * and execution. Never resumes a previously stored
   * operation or automatically retries a mutation.
   */
  /**
   * Bind recovery restoration to an exact metadata snapshot.
   * This method does not authorize session adoption.
   */
  prepareBoundRestoration<T>(
    expected: BrowserCoordinationMetadata,
    isAuthorized: () => boolean,
    execute: (
      metadata: BrowserCoordinationMetadata,
    ) => Promise<T>,
  ): Promise<
    BrowserAuthLockResult<
      T | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
    >
  > {
    let snapshot: BrowserCoordinationMetadata;

    try {
      snapshot = parseBrowserCoordinationMetadata(expected);

      if (
        snapshot.operation !== null ||
        snapshot.preparation != null ||
        snapshot.refresh === null ||
        BigInt(snapshot.context.revision) < 1n
      ) {
        return Promise.resolve(Object.freeze({
          kind: 'COMPLETED' as const,
          value: this.required(),
        }));
      }
    } catch {
      return Promise.resolve(Object.freeze({
        kind: 'COMPLETED' as const,
        value: this.required(),
      }));
    }

    let authorized = false;

    return this.prepareAndExecute(
      'SESSION_RESTORE',
      async prepared => {
        if (
          !authorized ||
          !this.matches(prepared) ||
          prepared.operation?.kind !== 'SESSION_RESTORE' ||
          prepared.refresh === null ||
          snapshot.refresh === null ||
          prepared.context.slot !== snapshot.context.slot ||
          prepared.context.revision !== snapshot.context.revision ||
          prepared.context.expiresAt !== snapshot.context.expiresAt ||
          prepared.refresh.slot !== snapshot.refresh.slot ||
          prepared.refresh.generation !== snapshot.refresh.generation ||
          prepared.refresh.expiresAt !== snapshot.refresh.expiresAt ||
          !this.withinLifetime(prepared.refresh.expiresAt) ||
          isAuthorized() !== true
        ) {
          return this.required();
        }

        return await execute(prepared);
      },
      current => {
        if (
          authorized ||
          !sameBrowserMetadata(current, snapshot) ||
          current.refresh === null ||
          !this.withinLifetime(current.refresh.expiresAt) ||
          isAuthorized() !== true
        ) {
          return false;
        }

        authorized = true;

        return true;
      },
    );
  }

  prepareAndExecute<T>(
    kind: BrowserPreparationKind,
    execute: (
      metadata: BrowserCoordinationMetadata,
    ) => Promise<T>,
    preflight?: (
      metadata: BrowserCoordinationMetadata,
    ) => boolean,
  ): Promise<
    BrowserAuthLockResult<
      T | Readonly<{ kind: 'RECOVERY_REQUIRED' }>
    >
  > {
    return this.lock.run(async () => {
      const current = this.current();

      if (
        current === null ||
        current.operation !== null ||
        current.preparation != null
      ) {
        return this.required();
      }

      if (preflight && !preflight(current)) {
        return this.required();
      }

      const marker = beginDurablePreparationMetadata(
        current,
        this.newRequestId(),
        kind,
      );

      if (
        !this.matches(current) ||
        !this.save(marker) ||
        !this.matches(marker)
      ) {
        return this.required();
      }

      const request = marker.preparation!;

      const response = await firstValueFrom(
        this.api.prepareDurableOperation(
          contextReference(marker),
          request.kind,
          request.requestId,
        ),
      );

      if (!this.matches(marker)) {
        return this.required();
      }

      const prepared = acceptDurablePreparationMetadata(
        marker, response,
      );

      if (
        prepared.operation === null ||
        !this.withinLifetime(prepared.operation.expiresAt) ||
        !this.save(prepared) ||
        !this.matches(prepared)
      ) {
        return this.required();
      }

      const confirmation = await firstValueFrom(
        this.api.confirmOperation(
          operationReference(prepared),
          prepared.operation.kind,
        ),
      );

      assertOperationConfirmation(prepared, confirmation);

      if (
        !this.matches(prepared) ||
        !this.withinLifetime(prepared.operation.expiresAt)
      ) {
        return this.required();
      }

      return await execute(prepared);
    });
  }

  /**
   * Execute an explicit existing-operation action using
   * the same origin-wide lock as fresh preparation.
   * Does not prepare or replay an operation.
   */
  runExistingOperation<T>(
    action: () => Promise<T>,
  ): Promise<BrowserAuthLockResult<T>> {
    return this.lock.run(action);
  }

  inspect(): Promise<
    BrowserAuthLockResult<DurablePreparationResult>
  > {
    return this.lock.run(async () => {
      const metadata = this.current();
      const marker = metadata?.preparation;

      if (metadata === null || marker == null) {
        return this.required();
      }

      const response = await firstValueFrom(
        this.api.preparationStatus(
          contextReference(metadata),
          marker.kind,
          marker.requestId,
        ),
      );

      if (
        response.requestId !== marker.requestId ||
        !this.matches(metadata)
      ) {
        return this.required();
      }

      // Absence is not proof that a delayed request cannot commit.
      // Inspection never clears the marker.
      return Object.freeze({
        kind: 'PREPARATION_STATUS' as const,
        requestId: marker.requestId,
        outcome: response.outcome,
      });
    });
  }

  cancel(
    requestId: string,
  ): Promise<BrowserAuthLockResult<DurablePreparationResult>> {
    return this.lock.run(async () => {
      const metadata = this.current();
      const marker = metadata?.preparation;

      if (
        metadata === null ||
        marker == null ||
        marker.requestId !== requestId
      ) {
        return this.required();
      }

      const response = await firstValueFrom(
        this.api.cancelPreparationRequest(
          contextReference(metadata),
          marker.kind,
          marker.requestId,
        ),
      );

      if (!this.matches(metadata)) {
        return this.required();
      }

      const cancelled = acceptDurableCancellationMetadata(
        metadata, response,
      );

      if (
        !this.save(cancelled) ||
        !this.matches(cancelled)
      ) {
        return this.required();
      }

      return Object.freeze({
        kind: 'CANCELLED' as const,
        requestId,
      });
    });
  }

  private current(): BrowserCoordinationMetadata | null {
    const result = this.storage.read();

    if (
      result.kind !== 'AVAILABLE' ||
      BigInt(result.metadata.context.revision) < 1n ||
      !this.withinLifetime(result.metadata.context.expiresAt)
    ) {
      return null;
    }

    return result.metadata;
  }

  private matches(
    expected: BrowserCoordinationMetadata,
  ): boolean {
    const current = this.current();

    return current !== null &&
      sameBrowserMetadata(current, expected);
  }

  private withinLifetime(expiresAt: string): boolean {
    const now = this.now();

    return Number.isFinite(now) &&
      now < Date.parse(expiresAt);
  }

  private save(metadata: BrowserCoordinationMetadata): boolean {
    if (
      !this.withinLifetime(metadata.context.expiresAt) ||
      this.storage.write(metadata) !== 'SAVED'
    ) {
      return false;
    }

    // Notifications are hints, not authorization.
    // Stop this operation if notification delivery is unavailable.
    return this.notification.publish();
  }

  private required(): Readonly<{ kind: 'RECOVERY_REQUIRED' }> {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}
