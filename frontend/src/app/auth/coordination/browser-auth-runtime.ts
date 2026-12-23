import {
  BrowserAuthLock,
} from './browser-auth-lock';

import {
  BrowserAuthNotification,
  BROWSER_AUTH_CHANNEL_NAME,
} from './browser-auth-notification';

import {
  BrowserCoordinationStorage,
  BROWSER_COORDINATION_STORAGE_KEY,
} from './browser-coordination-storage';

export interface BrowserAuthRuntime {
  readonly lock: BrowserAuthLock;
  readonly storage: BrowserCoordinationStorage;
  readonly notification: BrowserAuthNotification;
  readonly newRequestId: () => string;
  readonly close: () => void;
}

export type BrowserAuthRuntimeResult =
  | Readonly<{
      kind: 'AVAILABLE';
      runtime: BrowserAuthRuntime;
    }>
  | Readonly<{
      kind: 'UNAVAILABLE';
    }>;

type BrowserEnvironment = Pick<
  Window,
  | 'isSecureContext'
  | 'navigator'
  | 'localStorage'
  | 'crypto'
  | 'addEventListener'
  | 'removeEventListener'
> & {
  readonly BroadcastChannel: typeof BroadcastChannel;
};

const UNAVAILABLE = Object.freeze({
  kind: 'UNAVAILABLE' as const,
});

/**
 * Constructs browser coordination primitives.
 *
 * No authentication, HTTP requests, credential storage,
 * metadata replacement or automatic recovery.
 *
 * Notifications only invalidate local assumptions.
 * Server-side evidence remains authoritative.
 */
export function createBrowserAuthRuntime(
  environment: BrowserEnvironment | null,
  onChanged: () => void,
): BrowserAuthRuntimeResult {
  let notification: BrowserAuthNotification | null = null;
  let channel: BroadcastChannel | null = null;
  let listener: ((event: StorageEvent) => void) | null = null;
  let closed = false;

  const close = (): void => {
    if (closed) {
      return;
    }

    closed = true;

    if (listener !== null && environment !== null) {
      try {
        environment.removeEventListener('storage', listener);
      } catch {
        // Remain permanently closed.
      }
    }

    if (notification !== null) {
      notification.close();
    } else if (channel !== null) {
      try {
        channel.close();
      } catch {
        // No reopening or fallback.
      }
    }
  };

  try {
    if (
      environment === null ||
      environment.isSecureContext !== true ||
      typeof onChanged !== 'function'
    ) {
      return UNAVAILABLE;
    }

    const locks = environment.navigator.locks;
    const storage = environment.localStorage;
    const crypto = environment.crypto;
    const Channel = environment.BroadcastChannel;

    if (
      !locks ||
      typeof locks.request !== 'function' ||
      !storage ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function' ||
      !crypto ||
      typeof crypto.randomUUID !== 'function' ||
      typeof Channel !== 'function' ||
      typeof environment.addEventListener !== 'function' ||
      typeof environment.removeEventListener !== 'function'
    ) {
      return UNAVAILABLE;
    }

    const metadata = new BrowserCoordinationStorage(storage, () => !closed);

    if (metadata.read().kind === 'UNAVAILABLE') {
      return UNAVAILABLE;
    }

    const invalidate = (): void => {
      if (closed) {
        return;
      }

      try {
        onChanged();
      } catch {
        // Invalidation is not authentication.
      }
    };

    channel = new Channel(BROWSER_AUTH_CHANNEL_NAME);

    notification = new BrowserAuthNotification(
      channel,
      invalidate,
    );

    if (!notification.start()) {
      close();
      return UNAVAILABLE;
    }

    listener = (event: StorageEvent): void => {
      if (
        !closed &&
        event.storageArea === storage &&
        (
          event.key === BROWSER_COORDINATION_STORAGE_KEY ||
          event.key === null
        )
      ) {
        invalidate();
      }
    };

    environment.addEventListener('storage', listener);

    const runtime: BrowserAuthRuntime = Object.freeze({
      lock: new BrowserAuthLock(locks, () => !closed),
      storage: metadata,
      notification,
      newRequestId: (): string => {
        if (closed) {
          throw new Error('Browser coordination unavailable.');
        }

        const id = crypto.randomUUID();

        if (
          typeof id !== 'string' ||
          id.length !== 36 ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
        ) {
          throw new Error('Browser coordination unavailable.');
        }

        return id;
      },
      close,
    });

    return Object.freeze({
      kind: 'AVAILABLE' as const,
      runtime,
    });
  } catch {
    close();
    return UNAVAILABLE;
  }
}
