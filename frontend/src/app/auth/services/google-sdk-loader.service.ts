import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';

import {
  GOOGLE_CLIENT_ID,
  GOOGLE_IDENTITY_SCRIPT_URL,
  isValidGoogleClientId,
} from '../config/google-sdk.config';

export interface GoogleCredentialResponse {
  readonly credential: string;
  readonly select_by?: string;
}

export interface GoogleIdentityConfiguration {
  readonly client_id: string;
  readonly nonce: string;
  readonly callback: (
    response: GoogleCredentialResponse,
  ) => void;
  readonly auto_select: false;
  readonly ux_mode: 'popup';
}

export interface GoogleButtonConfiguration {
  readonly type: 'standard';
  readonly theme:
    | 'outline'
    | 'filled_blue'
    | 'filled_black';
  readonly size: 'large' | 'medium' | 'small';
  readonly text:
    | 'continue_with'
    | 'signin_with'
    | 'signup_with';
  readonly shape?:
    | 'rectangular'
    | 'pill';
  readonly width?: number;
}

export interface GoogleIdentityApi {
  initialize(
    configuration: GoogleIdentityConfiguration,
  ): void;

  renderButton(
    parent: HTMLElement,
    configuration: GoogleButtonConfiguration,
  ): void;

  cancel(): void;
}

export type GoogleSdkLoadResult =
  | Readonly<{
      kind: 'READY';
      api: GoogleIdentityApi;
    }>
  | Readonly<{
      kind:
        | 'NOT_CONFIGURED'
        | 'BROWSER_UNAVAILABLE'
        | 'LOAD_FAILED'
        | 'TIMEOUT'
        | 'INVALID_SDK'
        | 'SCRIPT_CONFLICT';
    }>;

const LOAD_TIMEOUT_MS = 15_000;

type GoogleSdkWindow = Window & {
  google?: {
    accounts?: {
      id?: unknown;
    };
  };
};

function readIdentityApi(
  browser: Window,
): GoogleIdentityApi | null {
  const candidate =
    (browser as GoogleSdkWindow)
      .google?.accounts?.id;

  if (
    typeof candidate !== 'object' ||
    candidate === null
  ) {
    return null;
  }

  const api =
    candidate as Partial<GoogleIdentityApi>;

  if (
    typeof api.initialize !== 'function' ||
    typeof api.renderButton !== 'function' ||
    typeof api.cancel !== 'function'
  ) {
    return null;
  }

  return api as GoogleIdentityApi;
}

@Injectable({ providedIn: 'root' })
export class GoogleSdkLoaderService {
  readonly #document = inject(DOCUMENT);
  readonly #clientId = inject(GOOGLE_CLIENT_ID);

  #pending: Promise<GoogleSdkLoadResult> | null =
    null;

  #ready: GoogleSdkLoadResult | null = null;

  #timedOut = false;

  isConfigured(): boolean {
    return isValidGoogleClientId(this.#clientId);
  }

  load(): Promise<GoogleSdkLoadResult> {
    if (!this.isConfigured()) {
      return Promise.resolve(
        Object.freeze({
          kind: 'NOT_CONFIGURED',
        }),
      );
    }

    const browser = this.#document.defaultView;

    if (!browser || !this.#document.head) {
      return Promise.resolve(
        Object.freeze({
          kind: 'BROWSER_UNAVAILABLE',
        }),
      );
    }

    if (this.#timedOut) {
      return Promise.resolve(
        Object.freeze({
          kind: 'SCRIPT_CONFLICT',
        }),
      );
    }

    if (this.#ready !== null) {
      return Promise.resolve(this.#ready);
    }

    if (this.#pending !== null) {
      return this.#pending;
    }

    const operation = Promise.resolve()
      .then(() => this.#loadScript(browser))
      .catch(
        (): GoogleSdkLoadResult =>
          Object.freeze({
            kind: 'LOAD_FAILED',
          }),
      )
      .then(result => {
        if (result.kind === 'READY') {
          this.#ready = result;
        }

        return result;
      })
      .finally(() => {
        this.#pending = null;
      });

    this.#pending = operation;

    return operation;
  }

  #loadScript(
    browser: Window,
  ): Promise<GoogleSdkLoadResult> {
    const existingScripts = Array.from(
      this.#document.scripts,
    ).filter(
      script =>
        script.src === GOOGLE_IDENTITY_SCRIPT_URL,
    );

    if (existingScripts.length !== 0) {
      return Promise.resolve(
        Object.freeze({
          kind: 'SCRIPT_CONFLICT',
        }),
      );
    }

    if (
      (browser as GoogleSdkWindow).google
        ?.accounts?.id !== undefined
    ) {
      return Promise.resolve(
        Object.freeze({
          kind: 'SCRIPT_CONFLICT',
        }),
      );
    }

    return new Promise(resolve => {
      const script =
        this.#document.createElement('script');

      script.src = GOOGLE_IDENTITY_SCRIPT_URL;
      script.async = true;

      let settled = false;
      let timer: number | undefined;

      const finish = (
        result: GoogleSdkLoadResult,
      ): void => {
        if (settled) {
          return;
        }

        settled = true;

        if (result.kind === 'TIMEOUT') {
          this.#timedOut = true;
        }

        if (timer !== undefined) {
          browser.clearTimeout(timer);
        }

        script.removeEventListener(
          'load',
          onLoad,
        );

        script.removeEventListener(
          'error',
          onError,
        );

        if (result.kind !== 'READY') {
          script.remove();
        }

        resolve(Object.freeze(result));
      };

      const onLoad = (): void => {
        try {
          const api = readIdentityApi(browser);

          if (api === null) {
            finish({ kind: 'INVALID_SDK' });
            return;
          }

          finish({
            kind: 'READY',
            api,
          });
        } catch {
          finish({ kind: 'INVALID_SDK' });
        }
      };

      const onError = (): void => {
        finish({ kind: 'LOAD_FAILED' });
      };

      script.addEventListener(
        'load',
        onLoad,
        { once: true },
      );

      script.addEventListener(
        'error',
        onError,
        { once: true },
      );

      try {
        timer = browser.setTimeout(
          () => finish({ kind: 'TIMEOUT' }),
          LOAD_TIMEOUT_MS,
        );

        this.#document.head.appendChild(script);
      } catch {
        finish({ kind: 'LOAD_FAILED' });
      }
    });
  }
}
