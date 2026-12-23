import {
  acceptReconciledRevocationMetadata,
} from './browser-revocation-reconciliation.policy';

import {
  parseBrowserCoordinationMetadata,
  parseBrowserLogoutMetadata,
  beginLogoutPreparationMetadata,
  acceptLogoutPreparationMetadata,
  acceptCancelledLogoutPreparationMetadata,
  acceptAcknowledgedLogoutMetadata,
  acceptResolvedExpiredLogoutMetadata,
  sameBrowserLogoutMetadata,
  type BrowserLogoutMetadata,
  type BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

export const BROWSER_COORDINATION_STORAGE_KEY =
  'cricket-auction.auth.coordination.v1';

const MAX_METADATA_LENGTH = 4096;

export type BrowserMetadataReadResult =
  | Readonly<{ kind: 'EMPTY' }>
  | Readonly<{
      kind: 'AVAILABLE';
      metadata: BrowserCoordinationMetadata;
    }>
  | Readonly<{ kind: 'INVALID' }>
  | Readonly<{ kind: 'UNAVAILABLE' }>;

export type BrowserLogoutMetadataReadResult =
  | Exclude<BrowserMetadataReadResult, { kind: 'AVAILABLE' }>
  | Readonly<{
      kind: 'AVAILABLE';
      metadata: BrowserLogoutMetadata;
    }>;

export type BrowserMetadataWriteResult =
  | 'SAVED'
  | 'INVALID'
  | 'UNAVAILABLE'
  | 'UNCONFIRMED';

type MetadataStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Stores non-secret references only.
 *
 * This adapter does not establish authentication, acquire
 * cross-tab locks, clear recovery records, or authorize
 * server mutations.
 *
 * Production callers must hold the approved browser lock.
 */
export class BrowserCoordinationStorage {
  constructor(
    private readonly storage: MetadataStorage,
    private readonly isAvailable: () => boolean = () => true,
  ) {}

  read(): BrowserMetadataReadResult {
    if (!this.isAvailable()) {
      return Object.freeze({ kind: 'UNAVAILABLE' });
    }

    let raw: string | null;

    try {
      raw = this.storage.getItem(
        BROWSER_COORDINATION_STORAGE_KEY,
      );
    } catch {
      return Object.freeze({ kind: 'UNAVAILABLE' });
    }

    if (raw === null) {
      return Object.freeze({ kind: 'EMPTY' });
    }

    if (
      typeof raw !== 'string' ||
      raw.length === 0 ||
      raw.length > MAX_METADATA_LENGTH
    ) {
      return Object.freeze({ kind: 'INVALID' });
    }

    try {
      const metadata = parseBrowserCoordinationMetadata(
        JSON.parse(raw),
      );

      return Object.freeze({
        kind: 'AVAILABLE',
        metadata,
      });
    } catch {
      return Object.freeze({ kind: 'INVALID' });
    }
  }

  /**
   * Reads logout-specific metadata from the existing
   * coordination storage key. No separate storage namespace.
   */
  readLogout(): BrowserLogoutMetadataReadResult {
    if (!this.isAvailable()) {
      return Object.freeze({ kind: 'UNAVAILABLE' });
    }

    let raw: string | null;

    try {
      raw = this.storage.getItem(
        BROWSER_COORDINATION_STORAGE_KEY,
      );
    } catch {
      return Object.freeze({ kind: 'UNAVAILABLE' });
    }

    if (raw === null) {
      return Object.freeze({ kind: 'EMPTY' });
    }

    if (
      typeof raw !== 'string' ||
      raw.length === 0 ||
      raw.length > MAX_METADATA_LENGTH
    ) {
      return Object.freeze({ kind: 'INVALID' });
    }

    try {
      return Object.freeze({
        kind: 'AVAILABLE',
        metadata: parseBrowserLogoutMetadata(JSON.parse(raw)),
      });
    } catch {
      return Object.freeze({ kind: 'INVALID' });
    }
  }

  /**
   * All logout writes require the existing exclusive browser
   * lock. Snapshot comparison is an additional consistency
   * check, not a replacement for that lock.
   */
  beginLogout(
    expected: BrowserCoordinationMetadata,
    requestId: string,
  ): BrowserMetadataWriteResult {
    try {
      const original = parseBrowserCoordinationMetadata(expected);

      const candidate = beginLogoutPreparationMetadata(
        original,
        requestId,
      );

      const stored = this.read();

      if (stored.kind === 'UNAVAILABLE') {
        return 'UNAVAILABLE';
      }

      if (
        stored.kind !== 'AVAILABLE' ||
        JSON.stringify(stored.metadata) !== JSON.stringify(original)
      ) {
        return 'UNCONFIRMED';
      }

      return this.persistSerialized(JSON.stringify(candidate));
    } catch {
      return 'INVALID';
    }
  }

  attachLogout(
    expected: BrowserLogoutMetadata,
    response: unknown,
  ): BrowserMetadataWriteResult {
    try {
      const original = parseBrowserLogoutMetadata(expected);

      const candidate = acceptLogoutPreparationMetadata(
        original,
        response,
      );

      const stored = this.readLogout();

      if (stored.kind === 'UNAVAILABLE') {
        return 'UNAVAILABLE';
      }

      if (
        stored.kind !== 'AVAILABLE' ||
        !sameBrowserLogoutMetadata(stored.metadata, original)
      ) {
        return 'UNCONFIRMED';
      }

      return this.persistSerialized(JSON.stringify(candidate));
    } catch {
      return 'INVALID';
    }
  }

  /**
   * Removes only an exact logout preparation after
   * validated server-confirmed cancellation.
   *
   * An attached operation cannot be cancelled here.
   * The caller must retain the exclusive browser lock.
   */
  cancelLogoutPreparation(
    expected: BrowserLogoutMetadata,
    response: unknown,
  ): BrowserMetadataWriteResult {
    try {
      const original = parseBrowserLogoutMetadata(expected);

      const candidate =
        acceptCancelledLogoutPreparationMetadata(
          original,
          response,
        );

      const stored = this.readLogout();

      if (stored.kind === 'UNAVAILABLE') {
        return 'UNAVAILABLE';
      }

      if (
        stored.kind !== 'AVAILABLE' ||
        !sameBrowserLogoutMetadata(
          stored.metadata,
          original,
        )
      ) {
        return 'UNCONFIRMED';
      }

      return this.persistSerialized(
        JSON.stringify(candidate),
      );
    } catch {
      return 'INVALID';
    }
  }

  /**
   * Finalize only an exactly acknowledged durable logout.
   *
   * The exclusive lock must remain held. Never overwrite
   * an unrelated or newer persisted snapshot.
   */
  acknowledgeLogout(
    expected: BrowserLogoutMetadata,
    response: unknown,
  ): BrowserMetadataWriteResult {
    try {
      const original = parseBrowserLogoutMetadata(expected);

      const candidate = acceptAcknowledgedLogoutMetadata(
        original,
        response,
      );

      const stored = this.readLogout();

      if (stored.kind === 'UNAVAILABLE') {
        return 'UNAVAILABLE';
      }

      if (
        stored.kind !== 'AVAILABLE' ||
        !sameBrowserLogoutMetadata(
          stored.metadata,
          original,
        )
      ) {
        return 'UNCONFIRMED';
      }

      return this.persistSerialized(
        JSON.stringify(candidate),
      );
    } catch {
      return 'INVALID';
    }
  }


  /**
   * Persist only an exact resolved expired logout.
   *
   * The caller must independently verify the server receipt,
   * local anonymous state and runtime fence while holding
   * the existing exclusive browser coordination lock.
   *
   * No authentication or restriction mutation occurs here.
   */
  resolveExpiredLogout(
    expected: BrowserLogoutMetadata,
    response: unknown,
    now: number,
  ): BrowserMetadataWriteResult {
    try {
      const original = parseBrowserLogoutMetadata(expected);

      const candidate = acceptResolvedExpiredLogoutMetadata(
        original,
        response,
        now,
      );

      const stored = this.readLogout();

      if (stored.kind === 'UNAVAILABLE') {
        return 'UNAVAILABLE';
      }

      if (
        stored.kind !== 'AVAILABLE' ||
        !sameBrowserLogoutMetadata(
          stored.metadata,
          original,
        )
      ) {
        return 'UNCONFIRMED';
      }

      return this.persistSerialized(
        JSON.stringify(candidate),
      );
    } catch {
      return 'INVALID';
    }
  }

  /**
   * Compare the exact original stable metadata before
   * installing authoritative revocation reconciliation.
   *
   * Caller must retain the exclusive browser lock.
   */
  reconcileRevokedSession(
    expected: BrowserCoordinationMetadata,
    response: unknown,
  ): BrowserMetadataWriteResult {
    try {
      const original =
        parseBrowserCoordinationMetadata(expected);

      const candidate =
        acceptReconciledRevocationMetadata(
          original,
          response,
        );

      const stored = this.read();

      if (stored.kind === 'UNAVAILABLE') {
        return 'UNAVAILABLE';
      }

      if (
        stored.kind !== 'AVAILABLE' ||
        JSON.stringify(stored.metadata) !==
          JSON.stringify(original)
      ) {
        return 'UNCONFIRMED';
      }

      return this.persistSerialized(
        JSON.stringify(candidate),
      );
    } catch {
      return 'INVALID';
    }
  }

  write(value: unknown): BrowserMetadataWriteResult {
    if (!this.isAvailable()) {
      return 'UNAVAILABLE';
    }

    let serialized: string;

    try {
      serialized = JSON.stringify(
        parseBrowserCoordinationMetadata(value),
      );
    } catch {
      return 'INVALID';
    }

    // Ordinary authentication workflows must not overwrite
    // a retained logout operation or preparation marker.
    const logout = this.readLogout();

    if (logout.kind === 'AVAILABLE') {
      return 'INVALID';
    }

    if (logout.kind === 'UNAVAILABLE') {
      return 'UNCONFIRMED';
    }

    return this.persistSerialized(serialized);
  }

  private persistSerialized(
    serialized: string,
  ): BrowserMetadataWriteResult {
    if (!this.isAvailable()) {
      return 'UNAVAILABLE';
    }

    if (serialized.length > MAX_METADATA_LENGTH) {
      return 'INVALID';
    }

    try {
      this.storage.setItem(
        BROWSER_COORDINATION_STORAGE_KEY,
        serialized,
      );
    } catch {
      // A failed write must not be assumed to have rolled back.
      return 'UNCONFIRMED';
    }

    try {
      return this.storage.getItem(
        BROWSER_COORDINATION_STORAGE_KEY,
      ) === serialized
        ? 'SAVED'
        : 'UNCONFIRMED';
    } catch {
      return 'UNCONFIRMED';
    }
  }
}
