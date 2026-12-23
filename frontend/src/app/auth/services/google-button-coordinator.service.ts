import { AuthRecoveryService } from './auth-recovery.service';
import {
  Injectable,
  inject,
  signal,
} from '@angular/core';

import {
  GOOGLE_CLIENT_ID,
  isValidGoogleClientId,
} from '../config/google-sdk.config';

import { AuthStateService } from '../state/auth-state.service';

import { AuthStartupService } from './auth-startup.service';

import {
  GoogleSdkLoaderService,
  type GoogleIdentityApi,
  type GoogleCredentialResponse,
} from './google-sdk-loader.service';

import {
  GoogleButtonRendererService,
  type GoogleButtonTheme,
} from './google-button-renderer.service';

import {
  GoogleAuthWorkflowService,
  type GoogleAuthenticationResult,
} from './google-auth-workflow.service';

export type GoogleButtonStatus =
  | 'IDLE'
  | 'PREPARING'
  | 'READY'
  | 'AUTHENTICATING'
  | 'COMPLETED'
  | 'EXPIRED'
  | 'NOT_CONFIGURED'
  | 'UNAVAILABLE';

export interface GoogleButtonMount {
  readonly parent: HTMLElement;
  readonly theme: GoogleButtonTheme;
  readonly width: number;
  readonly onResult: (
    result: GoogleAuthenticationResult,
  ) => void;
}

interface ActiveMount {
  readonly options: GoogleButtonMount;
  generation: number | null;
  api: GoogleIdentityApi | null;
  nonce: string | null;
  expiresAt: number;
  accepted: boolean;
  readonly owner: symbol;

  ownsWorkflow: boolean;
  completed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

@Injectable({ providedIn: 'root' })
export class GoogleButtonCoordinatorService {
  readonly #clientId = inject(GOOGLE_CLIENT_ID);
  readonly #startup = inject(AuthStartupService);
  readonly #state = inject(AuthStateService);
  readonly #recovery = inject(AuthRecoveryService);
  readonly #loader = inject(GoogleSdkLoaderService);
  readonly #renderer = inject(GoogleButtonRendererService);
  readonly #workflow = inject(GoogleAuthWorkflowService);

  readonly #status = signal<GoogleButtonStatus>('IDLE');

  readonly status = this.#status.asReadonly();

  #active: ActiveMount | null = null;

  #pendingChallengeMount: ActiveMount | null = null;

  #pendingAuthenticationMount: ActiveMount | null = null;

  async mount(
    options: GoogleButtonMount,
  ): Promise<boolean> {
    if (this.#recovery.required()) {
      return false;
    }

    if (
      this.#active !== null ||
      this.#pendingChallengeMount !== null ||
      this.#pendingAuthenticationMount !== null
    ) {
      return false;
    }

    if (!isValidGoogleClientId(this.#clientId)) {
      this.#status.set('NOT_CONFIGURED');
      return false;
    }

    if (
      !options.parent.isConnected ||
      !Number.isFinite(options.width) ||
      options.width <= 0 ||
      (
        options.theme !== 'light' &&
        options.theme !== 'dark'
      )
    ) {
      this.#status.set('UNAVAILABLE');
      return false;
    }

    const active: ActiveMount = {
      options: Object.freeze({ ...options }),
      generation: null,
      api: null,
      nonce: null,
      expiresAt: 0,
      accepted: false,
      owner: Symbol('google-button-mount'),

      ownsWorkflow: false,
      completed: false,
      timer: null,
    };

    this.#active = active;
    this.#status.set('PREPARING');

    try {
      await this.#startup.initialize();

      if (this.#active !== active) {
        return false;
      }

      if (
        this.#recovery.required() ||
        this.#state.status() !== 'ANONYMOUS' ||
        !active.options.parent.isConnected
      ) {
        return this.#fail(active, 'UNAVAILABLE');
      }

      active.generation = this.#state.getGeneration();

      const loaded = await this.#loader.load();

      if (this.#active !== active) {
        return false;
      }

      if (
        loaded.kind !== 'READY' ||
        !this.#isCurrent(active)
      ) {
        return this.#fail(active, 'UNAVAILABLE');
      }

      active.api = loaded.api;

      if (this.#workflow.getPendingEnrollment() !== null) {
        return this.#fail(active, 'UNAVAILABLE');
      }

      this.#pendingChallengeMount = active;

      const challenge = await (async () => {
        try {
          return await this.#workflow.requestChallenge(active.owner);
        } finally {
          if (this.#pendingChallengeMount === active) {
            this.#pendingChallengeMount = null;
          }
        }
      })();

      if (this.#active !== active) {
        return false;
      }

      if (challenge.kind !== 'CHALLENGE_READY') {
        return this.#fail(
          active,
          challenge.kind === 'EXPIRED'
            ? 'EXPIRED'
            : 'UNAVAILABLE',
        );
      }

      active.ownsWorkflow = true;
      active.nonce = challenge.nonce;
      active.expiresAt = Date.parse(challenge.expiresAt);

      if (!this.#isCurrent(active)) {
        return this.#fail(active, 'UNAVAILABLE');
      }

      if (
        !Number.isFinite(active.expiresAt) ||
        active.expiresAt <= Date.now() ||
        !this.#workflow.hasPendingChallenge()
      ) {
        return this.#fail(active, 'EXPIRED');
      }

      loaded.api.initialize({
        client_id: this.#clientId,
        nonce: challenge.nonce,
        auto_select: false,
        ux_mode: 'popup',
        callback: (response) => {
          void this.#accept(active, response);
        },
      });

      const rendered = this.#renderer.render(
        loaded.api,
        active.options.parent,
        active.options.theme,
        active.options.width,
      );

      if (!rendered) {
        return this.#fail(active, 'UNAVAILABLE');
      }

      this.#status.set('READY');

      active.timer = setTimeout(() => {
        if (
          this.#active === active &&
          !active.accepted
        ) {
          this.#fail(active, 'EXPIRED');
        }
      }, Math.max(0, active.expiresAt - Date.now()));

      return true;
    } catch {
      return this.#fail(active, 'UNAVAILABLE');
    }
  }

  /**
   * Keep an existing preparation mounted while its current
   * startup inspection temporarily restricts authentication.
   *
   * This cannot start a mount, render the SDK, accept a
   * credential, release recovery, or authorize a challenge.
   */
  canRetainPendingChallengeMount(): boolean {
    if (
      this.#status() !== 'PREPARING' ||
      !this.#recovery.isOnlyPendingStartupInspection()
    ) {
      return false;
    }

    const active = this.#active;

    return (
      active !== null &&
      this.#pendingChallengeMount === active &&
      this.#pendingAuthenticationMount === null &&
      active.options.parent.isConnected &&
      active.generation !== null &&
      this.#state.isCurrentGeneration(active.generation) &&
      this.#state.status() === 'ANONYMOUS' &&
      !active.accepted &&
      !active.completed
    );
  }

  unmount(parent: HTMLElement): void {
    const active = this.#active;

    if (
      active === null ||
      active.options.parent !== parent
    ) {
      return;
    }

    this.#release(active, !active.completed);
    this.#status.set('IDLE');
  }

  rerender(
    parent: HTMLElement,
    theme: GoogleButtonTheme,
    width: number,
  ): boolean {
    const active = this.#active;

    if (
      active === null ||
      active.options.parent !== parent ||
      active.api === null ||
      active.accepted ||
      this.#status() !== 'READY'
    ) {
      return false;
    }

    if (!this.#isCurrent(active)) {
      return this.#fail(active, 'UNAVAILABLE');
    }

    if (
      active.expiresAt <= Date.now() ||
      !this.#workflow.hasPendingChallenge()
    ) {
      return this.#fail(active, 'EXPIRED');
    }

    try {
      if (
        !this.#renderer.render(
          active.api,
          parent,
          theme,
          width,
        )
      ) {
        return this.#fail(active, 'UNAVAILABLE');
      }

      return true;
    } catch {
      return this.#fail(active, 'UNAVAILABLE');
    }
  }

  async #accept(
    active: ActiveMount,
    response: GoogleCredentialResponse,
  ): Promise<void> {
    if (
      this.#active !== active ||
      active.accepted ||
      this.#status() !== 'READY'
    ) {
      return;
    }

    if (!this.#isCurrent(active)) {
      this.#fail(active, 'UNAVAILABLE');
      return;
    }

    if (
      active.nonce === null ||
      active.expiresAt <= Date.now() ||
      !this.#workflow.hasPendingChallenge()
    ) {
      this.#fail(active, 'EXPIRED');
      return;
    }

    active.accepted = true;
    this.#clearTimer(active);
    this.#status.set('AUTHENTICATING');

    let result: GoogleAuthenticationResult;

    try {
      this.#renderer.clear(active.options.parent);

      if (
        !response ||
        typeof response.credential !== 'string'
      ) {
        result = Object.freeze({
          kind: 'INVALID_REQUEST',
        });
      } else {
        this.#pendingAuthenticationMount = active;

        try {
          result = await this.#workflow.authenticate(
            response.credential,
            active.nonce,
          );
        } finally {
          if (this.#pendingAuthenticationMount === active) {
            this.#pendingAuthenticationMount = null;
          }
        }
      }
    } catch {
      result = Object.freeze({
        kind: 'UNAVAILABLE',
      });
    }

    if (this.#active !== active) {
      return;
    }

    active.completed =
      result.kind === 'AUTHENTICATED' ||
      result.kind === 'REGISTRATION_REQUIRED';

    if (!active.completed && active.ownsWorkflow) {
      this.#workflow.cancelOwnedAttempt(active.owner);
    }

    active.ownsWorkflow = false;
    active.nonce = null;

    this.#status.set(
      active.completed ? 'COMPLETED' : 'UNAVAILABLE',
    );

    try {
      active.options.onResult(result);
    } catch {
      // A presentation callback cannot undo authentication.
    }
  }

  #isCurrent(active: ActiveMount): boolean {
    return (
      this.#active === active &&
      !this.#recovery.required() &&
      active.options.parent.isConnected &&
      active.generation !== null &&
      this.#state.status() === 'ANONYMOUS' &&
      this.#state.isCurrentGeneration(active.generation)
    );
  }

  #clearTimer(active: ActiveMount): void {
    if (active.timer !== null) {
      clearTimeout(active.timer);
      active.timer = null;
    }
  }

  #release(
    active: ActiveMount,
    cancelWorkflow: boolean,
  ): void {
    if (this.#active !== active) {
      return;
    }

    this.#active = null;
    this.#clearTimer(active);

    if (
      cancelWorkflow &&
      (
        active.ownsWorkflow ||
        this.#pendingChallengeMount === active
      )
    ) {
      this.#workflow.cancelOwnedAttempt(active.owner);
    }

    active.ownsWorkflow = false;
    active.nonce = null;

    try {
      this.#renderer.clear(active.options.parent);
    } catch {
      // Cleanup must not revive an obsolete mount.
    }
  }

  #fail(
    active: ActiveMount,
    status: 'UNAVAILABLE' | 'EXPIRED',
  ): false {
    if (this.#active === active) {
      this.#release(active, true);
      this.#status.set(status);
    }

    return false;
  }
}
