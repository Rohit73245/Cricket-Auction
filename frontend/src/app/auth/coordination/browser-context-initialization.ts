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
} from './browser-coordination-metadata.policy';

import {
  createPreparedContextMetadata,
  confirmContextMetadata,
  sameBrowserMetadata,
} from './browser-metadata-transition.policy';

type ContextApi = Pick<
  CoordinatedAuthApiService,
  'prepareContext' | 'confirmContext'
>;

export type ContextInitializationResult =
  | Readonly<{
      kind: 'CONTEXT_AVAILABLE';
      metadata: BrowserCoordinationMetadata;
    }>
  | Readonly<{
      kind: 'RECOVERY_REQUIRED';
    }>;

/**
 * Initializes non-secret browser context references.
 *
 * An available context is not an authenticated session.
 * No unresolved operation is cleared or replaced.
 */
export class BrowserContextInitialization {
  #uncertain = false;

  constructor(
    private readonly lock: BrowserAuthLock,
    private readonly storage: BrowserCoordinationStorage,
    private readonly notification: Pick<
      BrowserAuthNotification,
      'publish'
    >,
    private readonly api: ContextApi,
    private readonly now: () => number = Date.now,
  ) {}

  initialize(): Promise<
    BrowserAuthLockResult<ContextInitializationResult>
  > {
    return this.lock.run(async () => {
      const current = this.storage.read();

      if (
        current.kind === 'INVALID' ||
        current.kind === 'UNAVAILABLE'
      ) {
        return this.recoveryRequired();
      }

      let metadata: BrowserCoordinationMetadata;

      if (current.kind === 'EMPTY') {
        if (this.#uncertain) {
          return this.recoveryRequired();
        }

        this.#uncertain = true;

        metadata = createPreparedContextMetadata(
          await firstValueFrom(this.api.prepareContext()),
        );

        if (
          !this.withinLifetime(metadata) ||
          this.storage.read().kind !== 'EMPTY' ||
          !this.save(metadata)
        ) {
          return this.recoveryRequired();
        }
      } else {
        metadata = current.metadata;
      }

      if (
        !this.withinLifetime(metadata) ||
        metadata.operation !== null ||
        metadata.preparation != null
      ) {
        return this.recoveryRequired();
      }

      if (metadata.context.revision === '0') {
        if (metadata.refresh !== null) {
          return this.recoveryRequired();
        }

        this.#uncertain = true;

        const confirmed = confirmContextMetadata(
          metadata,
          await firstValueFrom(
            this.api.confirmContext(metadata.context.slot),
          ),
        );

        const latest = this.storage.read();

        if (
          latest.kind !== 'AVAILABLE' ||
          !sameBrowserMetadata(latest.metadata, metadata) ||
          !this.withinLifetime(confirmed) ||
          !this.save(confirmed)
        ) {
          return this.recoveryRequired();
        }

        metadata = confirmed;
      }

      if (BigInt(metadata.context.revision) < 1n) {
        return this.recoveryRequired();
      }

      this.#uncertain = false;

      return Object.freeze({
        kind: 'CONTEXT_AVAILABLE' as const,
        metadata,
      });
    });
  }

  private withinLifetime(
    metadata: BrowserCoordinationMetadata,
  ): boolean {
    const now = this.now();

    return (
      Number.isFinite(now) &&
      now < Date.parse(metadata.context.expiresAt)
    );
  }

  private save(
    metadata: BrowserCoordinationMetadata,
  ): boolean {
    if (this.storage.write(metadata) !== 'SAVED') {
      return false;
    }

    return this.notification.publish();
  }

  private recoveryRequired(): ContextInitializationResult {
    return Object.freeze({
      kind: 'RECOVERY_REQUIRED',
    });
  }
}
