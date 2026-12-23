export const BROWSER_AUTH_CHANNEL_NAME =
  'cricket-auction.auth.notifications.v1';

const NOTIFICATION = Object.freeze({
  version: 1,
  type: 'AUTH_METADATA_CHANGED',
} as const);

type NotificationChannel = Pick<
  BroadcastChannel,
  'postMessage' |
  'addEventListener' |
  'removeEventListener' |
  'close'
>;

export function isBrowserAuthNotification(
  value: unknown,
): boolean {
  try {
    if (
      typeof value !== 'object' ||
      value === null ||
      Array.isArray(value)
    ) {
      return false;
    }

    const prototype = Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      return false;
    }

    const keys = Reflect.ownKeys(value);

    if (
      keys.length !== 2 ||
      !keys.includes('version') ||
      !keys.includes('type')
    ) {
      return false;
    }

    const version = Object.getOwnPropertyDescriptor(
      value,
      'version',
    );

    const type = Object.getOwnPropertyDescriptor(
      value,
      'type',
    );

    return (
      version?.enumerable === true &&
      type?.enumerable === true &&
      Object.hasOwn(version, 'value') &&
      Object.hasOwn(type, 'value') &&
      version.value === 1 &&
      type.value === 'AUTH_METADATA_CHANGED'
    );
  } catch {
    return false;
  }
}

/**
 * Notifications are untrusted invalidation hints only.
 *
 * No credentials, identifiers, revisions or account
 * information are transmitted.
 *
 * Receiving a message never establishes authentication.
 */
export class BrowserAuthNotification {
  #closed = false;
  #subscribed = false;

  readonly #listener = (
    event: MessageEvent<unknown>,
  ): void => {
    if (
      this.#closed ||
      !isBrowserAuthNotification(event.data)
    ) {
      return;
    }

    try {
      this.onChanged();
    } catch {
      // A notification cannot authorize a state transition.
    }
  };

  constructor(
    private readonly channel: NotificationChannel | null,
    private readonly onChanged: () => void,
  ) {}

  start(): boolean {
    if (this.#closed || this.channel === null) {
      return false;
    }

    if (this.#subscribed) {
      return true;
    }

    try {
      this.channel.addEventListener(
        'message',
        this.#listener,
      );

      this.#subscribed = true;

      return true;
    } catch {
      return false;
    }
  }

  publish(): boolean {
    if (
      this.#closed ||
      !this.#subscribed ||
      this.channel === null
    ) {
      return false;
    }

    try {
      this.channel.postMessage(NOTIFICATION);
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    if (this.#closed) {
      return;
    }

    this.#closed = true;

    if (this.channel === null) {
      return;
    }

    try {
      this.channel.removeEventListener(
        'message',
        this.#listener,
      );
    } catch {
      // Remain permanently closed.
    }

    try {
      this.channel.close();
    } catch {
      // Never reopen an uncertain channel.
    }
  }
}
