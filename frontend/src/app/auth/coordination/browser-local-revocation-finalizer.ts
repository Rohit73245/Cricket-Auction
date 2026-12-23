import type { BrowserCoordinationStorage } from './browser-coordination-storage';

import {
  parseBrowserCoordinationMetadata,
  type BrowserCoordinationMetadata,
} from './browser-coordination-metadata.policy';

export interface LocalRevocationFinalizationState {
  status(): string;
  account(): Readonly<{ id: string }> | null;
  getGeneration(): number;
  getSessionLifecycleId(): number | null;
  getServerSessionId(): string | null;
  getAccessToken(): string | null;
  getAccessTokenForLogout(): string | null;
  finishAsAnonymous(generation: number): boolean;
}

export interface LocalRevocationIdentity {
  readonly generation: number;
  readonly lifecycleId: number;
  readonly userId: string;
  readonly sessionId: string;
}

export type LocalRevocationFinalizationOutcome =
  | Readonly<{
      kind: 'LOGGED_OUT';
      sessionId: string;
    }>
  | Readonly<{
      kind: 'SUPERSEDED' | 'UNCONFIRMED';
    }>;

interface LocalCompletion {
  readonly proof: object;
  readonly generation: number;
  readonly sessionId: string;
}

/**
 * Internal finalizer only.
 *
 * The caller must hold the browser coordination lock and
 * supply its own privately retained, verified server receipt.
 *
 * Public response objects are not authorization.
 * No network requests or storage writes are performed here.
 */
export class BrowserLocalRevocationFinalizer {
  #completion: LocalCompletion | null = null;

  finalizeLocked(
    state: LocalRevocationFinalizationState,
    storage: BrowserCoordinationStorage,
    identity: LocalRevocationIdentity,
    candidate: BrowserCoordinationMetadata,
    proof: object,
  ): LocalRevocationFinalizationOutcome {
    try {
      if (!this.matchesFinalSnapshot(storage, candidate)) {
        return Object.freeze({
          kind: 'UNCONFIRMED',
        });
      }

      const completion = this.#completion;

      if (completion !== null && completion.proof === proof) {
        return this.isAnonymousAtGeneration(state, completion.generation)
          ? Object.freeze({
              kind: 'LOGGED_OUT',
              sessionId: completion.sessionId,
            })
          : Object.freeze({
              kind: 'SUPERSEDED',
            });
      }

      if (!this.sameIdentity(state, identity)) {
        return Object.freeze({
          kind: 'SUPERSEDED',
        });
      }

      const nextGeneration = identity.generation + 1;

      if (!Number.isSafeInteger(nextGeneration)) {
        return Object.freeze({
          kind: 'UNCONFIRMED',
        });
      }

      // No asynchronous boundary between the immutable
      // session comparison and generation-guarded clearing.
      if (!state.finishAsAnonymous(identity.generation)) {
        return Object.freeze({
          kind: 'SUPERSEDED',
        });
      }

      if (!this.isAnonymousAtGeneration(state, nextGeneration)) {
        return Object.freeze({
          kind: 'UNCONFIRMED',
        });
      }

      // Preserve a non-secret local completion receipt in
      // case lock availability or the final local read becomes
      // uncertain after successful credential clearing.
      this.#completion = Object.freeze({
        proof,
        generation: nextGeneration,
        sessionId: identity.sessionId,
      });

      if (!this.matchesFinalSnapshot(storage, candidate)) {
        return Object.freeze({
          kind: 'UNCONFIRMED',
        });
      }

      return Object.freeze({
        kind: 'LOGGED_OUT',
        sessionId: identity.sessionId,
      });
    } catch {
      return Object.freeze({
        kind: 'UNCONFIRMED',
      });
    }
  }

  private matchesFinalSnapshot(
    storage: BrowserCoordinationStorage,
    expected: BrowserCoordinationMetadata,
  ): boolean {
    const candidate = parseBrowserCoordinationMetadata(expected);

    if (
      candidate.operation !== null ||
      candidate.preparation != null ||
      candidate.refresh !== null ||
      BigInt(candidate.context.revision) < 2n
    ) {
      return false;
    }

    const stored = storage.read();

    return (
      stored.kind === 'AVAILABLE' && JSON.stringify(stored.metadata) === JSON.stringify(candidate)
    );
  }

  private sameIdentity(
    state: LocalRevocationFinalizationState,
    identity: LocalRevocationIdentity,
  ): boolean {
    return (
      state.status() === 'AUTHENTICATED' &&
      state.getGeneration() === identity.generation &&
      state.getSessionLifecycleId() === identity.lifecycleId &&
      state.account()?.id === identity.userId &&
      state.getServerSessionId() === identity.sessionId
    );
  }

  private isAnonymousAtGeneration(
    state: LocalRevocationFinalizationState,
    generation: number,
  ): boolean {
    return (
      state.status() === 'ANONYMOUS' &&
      state.getGeneration() === generation &&
      state.account() === null &&
      state.getSessionLifecycleId() === null &&
      state.getServerSessionId() === null &&
      state.getAccessToken() === null &&
      state.getAccessTokenForLogout() === null
    );
  }
}
