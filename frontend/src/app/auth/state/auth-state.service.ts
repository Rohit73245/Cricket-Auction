import {
  computed,
  Injectable,
  signal,
} from '@angular/core';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

import {
  parseAccessCredentialsResponse,
  parseOwnAccountResponse,
} from '../models/auth-response.validation';

export type AuthStatus =
  | 'UNINITIALIZED'
  | 'RESTORING'
  | 'ANONYMOUS'
  | 'AUTHENTICATED';

export interface AuthPublicState {
  readonly status: AuthStatus;
  readonly account: OwnAccountResponse | null;
}

interface AuthenticatedSession {
  readonly serverSessionId: string | null;
  readonly credentials: AccessCredentialsResponse;
  readonly account: OwnAccountResponse;
  readonly expiresAt: number;
}

interface InternalAuthState {
  readonly generation: number;
  readonly status: AuthStatus;
  readonly session: AuthenticatedSession | null;
}

export class AuthStateTransitionError extends Error {
  constructor() {
    super('Invalid authentication state transition.');
    this.name = 'AuthStateTransitionError';
  }
}

/**
 * In-memory authentication state.
 *
 * Credentials are never persisted in browser storage.
 * Public reactive state deliberately excludes access tokens.
 *
 * Generation checks prevent obsolete asynchronous operations
 * from overwriting a newer authentication state.
 *
 * HTTP orchestration, refresh coordination and browser
 * lifecycle handling belong to separate services.
 */
@Injectable({
  providedIn: 'root',
})
export class AuthStateService {
  readonly #internal = signal<InternalAuthState>({
    generation: 0,
    status: 'UNINITIALIZED',
    session: null,
  });

  readonly state = computed<AuthPublicState>(() => {
    const current = this.#internal();

    return Object.freeze({
      status: current.status,
      account: current.session?.account ?? null,
    });
  });

  readonly status = computed(
    () => this.state().status,
  );

  readonly account = computed(
    () => this.state().account,
  );

  readonly isAuthenticated = computed(
    () => this.status() === 'AUTHENTICATED',
  );

  readonly isEmailVerified = computed(
    () => this.account()?.emailVerified === true,
  );

  readonly isInitialized = computed(
    () => {
      const status = this.status();

      return (
        status === 'ANONYMOUS' ||
        status === 'AUTHENTICATED'
      );
    },
  );

  /**
   * Capture the current generation before an asynchronous
   * authentication operation.
   */
  // Stable for the lifetime of an authenticated session.
  // Account updates and credential rotation do not change it.
  #sessionLifecycleId: number | null = null;

  getSessionLifecycleId(): number | null {
    return this.status() === 'AUTHENTICATED'
      ? this.#sessionLifecycleId
      : null;
  }

  /**
   * Internal session identity for coordinated refresh.
   * Never exposed through public reactive state.
   */
  getServerSessionId(): string | null {
    const current = this.#internal();

    return current.status === 'AUTHENTICATED'
      ? current.session?.serverSessionId ?? null
      : null;
  }

  getGeneration(): number {
    return this.#internal().generation;
  }

  isCurrentGeneration(
    generation: number,
  ): boolean {
    return (
      Number.isSafeInteger(generation) &&
      generation >= 0 &&
      generation === this.#internal().generation
    );
  }

  /**
   * Start initial session restoration.
   *
   * Only an uninitialized state can enter restoration.
   */
  beginRestoration(): number {
    const current = this.#internal();

    if (current.status !== 'UNINITIALIZED') {
      throw new AuthStateTransitionError();
    }

    const generation = this.nextGeneration(
      current.generation,
    );

    this.#internal.set({
      generation,
      status: 'RESTORING',
      session: null,
    });

    return generation;
  }

  /**
   * Invalidate earlier operations before a new explicit
   * authentication attempt.
   *
   * This clears local authentication only. Server-side
   * session revocation remains the workflow's responsibility.
   */
  beginAuthentication(): number {
    this.#sessionLifecycleId = null;
    const current = this.#internal();

    const generation = this.nextGeneration(
      current.generation,
    );

    this.#internal.set({
      generation,
      status: 'ANONYMOUS',
      session: null,
    });

    return generation;
  }

  /**
   * Complete an authentication operation only if its
   * generation is still current.
   *
   * receivedAt must be captured when the access credentials
   * are received, before any subsequent account request.
   */
  establishSession(
    generation: number,
    credentials: AccessCredentialsResponse,
    account: OwnAccountResponse,
    receivedAt: number,
    serverSessionId: string | null = null,
  ): boolean {
    if (!this.isCurrentGeneration(generation)) {
      return false;
    }

    const current = this.#internal();

    if (
      current.status !== 'RESTORING' &&
      current.status !== 'ANONYMOUS'
    ) {
      throw new AuthStateTransitionError();
    }

    const session = this.createSession(
      credentials,
      account,
      receivedAt,
      serverSessionId,
    );

    const establishedGeneration =
      this.nextGeneration(generation);

    this.#sessionLifecycleId = establishedGeneration;

    this.#internal.set({
      generation: establishedGeneration,
      status: 'AUTHENTICATED',
      session,
    });

    return true;
  }

  /**
   * Replace credentials after a successful refresh.
   *
   * Refresh cannot silently switch the authenticated account.
   */
  replaceCredentials(
    generation: number,
    credentials: AccessCredentialsResponse,
    receivedAt: number,
    serverSessionId: string | null = null,
  ): boolean {
    if (!this.isCurrentGeneration(generation)) {
      return false;
    }

    const current = this.#internal();

    if (
      current.status !== 'AUTHENTICATED' ||
      current.session === null
    ) {
      throw new AuthStateTransitionError();
    }

    if (
      current.session.serverSessionId !== serverSessionId
    ) {
      throw new AuthStateTransitionError();
    }

    const session = this.createSession(
      credentials,
      current.session.account,
      receivedAt,
      serverSessionId,
    );

    this.#internal.set({
      generation: this.nextGeneration(generation),
      status: 'AUTHENTICATED',
      session,
    });

    return true;
  }

  /**
   * Update account information without replacing the
   * current access credentials or extending their expiry.
   */
  updateAccount(
    generation: number,
    account: OwnAccountResponse,
  ): boolean {
    if (!this.isCurrentGeneration(generation)) {
      return false;
    }

    const current = this.#internal();

    if (
      current.status !== 'AUTHENTICATED' ||
      current.session === null
    ) {
      throw new AuthStateTransitionError();
    }

    const validated = parseOwnAccountResponse(
      account,
    );

    if (
      validated.id !==
      current.session.credentials.userId
    ) {
      throw new AuthStateTransitionError();
    }

    this.#internal.set({
      generation: this.nextGeneration(generation),
      status: 'AUTHENTICATED',
      session: {
        ...current.session,
        account: Object.freeze(validated),
      },
    });

    return true;
  }

  /**
   * Finish a failed or unsuccessful authentication
   * operation without clearing a newer session.
   */
  finishAsAnonymous(
    generation: number,
  ): boolean {
    if (!this.isCurrentGeneration(generation)) {
      return false;
    }

    this.clearSession();

    return true;
  }

  /**
   * Clear local authentication immediately and invalidate
   * all previously captured operation generations.
   */
  clearSession(): void {
    this.#sessionLifecycleId = null;
    const current = this.#internal();

    this.#internal.set({
      generation: this.nextGeneration(
        current.generation,
      ),
      status: 'ANONYMOUS',
      session: null,
    });
  }

  /**
   * Explicit access-token retrieval for authorized
   * transport orchestration.
   *
   * Expired credentials are never returned.
   */
  getAccessToken(): string | null {
    const session = this.#internal().session;

    if (
      session === null ||
      Date.now() >= session.expiresAt
    ) {
      return null;
    }

    return session.credentials.accessToken;
  }

  /**
   * Retrieve retained access credentials exclusively
   * for explicit server-side session revocation.
   *
   * Expired credentials must never be used for
   * protected resources or ordinary authorization.
   *
   * The backend independently verifies the signed
   * identity and requires the current session-bound
   * refresh credential for expired-token logout.
   */
  getAccessTokenForLogout(): string | null {
    const current = this.#internal();

    if (
      current.status !== 'AUTHENTICATED' ||
      current.session === null
    ) {
      return null;
    }

    return current.session.credentials.accessToken;
  }

  /**
   * Retrieve signed session evidence exclusively for refresh.
   *
   * Expired access tokens are accepted only as binding
   * evidence by the dedicated backend refresh endpoint.
   * Never use this method for protected resource access.
   */
  getAccessTokenForRefresh(): string | null {
    const current = this.#internal();

    if (
      current.status !== 'AUTHENTICATED' ||
      current.session === null
    ) {
      return null;
    }

    return current.session.credentials.accessToken;
  }

  /**
   * Expose expiry metadata without exposing credentials.
   */
  getAccessTokenExpiresAt(): number | null {
    return (
      this.#internal().session?.expiresAt ?? null
    );
  }

  private createSession(
    credentials: AccessCredentialsResponse,
    account: OwnAccountResponse,
    receivedAt: number,
    serverSessionId: string | null,
  ): AuthenticatedSession {
    if (
      serverSessionId !== null &&
      (
        typeof serverSessionId !== 'string' ||
        serverSessionId.length !== 36 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          serverSessionId,
        )
      )
    ) {
      throw new AuthStateTransitionError();
    }

    const validatedCredentials =
      parseAccessCredentialsResponse(credentials);

    const validatedAccount =
      parseOwnAccountResponse(account);

    if (
      validatedCredentials.userId !==
      validatedAccount.id
    ) {
      throw new AuthStateTransitionError();
    }

    if (
      validatedCredentials.accessToken.length > 4096
    ) {
      throw new AuthStateTransitionError();
    }

    const now = Date.now();

    if (
      !Number.isSafeInteger(receivedAt) ||
      receivedAt < 0 ||
      receivedAt > now
    ) {
      throw new AuthStateTransitionError();
    }

    const expiresAt =
      receivedAt +
      validatedCredentials.expiresIn * 1000;

    if (
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now
    ) {
      throw new AuthStateTransitionError();
    }

    return {
      serverSessionId,
      credentials: Object.freeze(
        validatedCredentials,
      ),
      account: Object.freeze(
        validatedAccount,
      ),
      expiresAt,
    };
  }

  private nextGeneration(
    generation: number,
  ): number {
    const next = generation + 1;

    if (!Number.isSafeInteger(next)) {
      throw new AuthStateTransitionError();
    }

    return next;
  }
}
