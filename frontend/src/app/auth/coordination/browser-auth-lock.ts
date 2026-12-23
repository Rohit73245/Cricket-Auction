export const BROWSER_AUTH_LOCK_NAME =
  'cricket-auction.auth.coordination.v1';

export type BrowserAuthLockResult<T> =
  | Readonly<{ kind: 'COMPLETED'; value: T }>
  | Readonly<{ kind: 'BUSY' }>
  | Readonly<{ kind: 'UNAVAILABLE' }>
  | Readonly<{ kind: 'UNCONFIRMED' }>;

/**
 * Supplementary origin-wide authentication lock.
 *
 * Server-side credential binding and database transactions
 * remain authoritative.
 *
 * No waiting queue, automatic retries or unlocked fallback.
 */
export class BrowserAuthLock {
  #running = false;

  constructor(
    private readonly locks: LockManager | null,
    private readonly isAvailable: () => boolean = () => true,
  ) {}

  async run<T>(
    operation: () => Promise<T>,
  ): Promise<BrowserAuthLockResult<T>> {
    if (!this.isAvailable()) {
      return Object.freeze({ kind: 'UNAVAILABLE' });
    }

    if (this.#running) {
      return Object.freeze({ kind: 'BUSY' });
    }

    if (
      this.locks === null ||
      typeof this.locks.request !== 'function'
    ) {
      return Object.freeze({ kind: 'UNAVAILABLE' });
    }

    this.#running = true;

    let entered = false;

    try {
      return await this.locks.request(
        BROWSER_AUTH_LOCK_NAME,
        {
          mode: 'exclusive',
          ifAvailable: true,
        },
        async (
          lock,
        ): Promise<BrowserAuthLockResult<T>> => {
          if (!this.isAvailable()) {
            return Object.freeze({ kind: 'UNAVAILABLE' });
          }

          if (lock === null) {
            return Object.freeze({ kind: 'BUSY' });
          }

          if (
            entered ||
            lock.name !== BROWSER_AUTH_LOCK_NAME ||
            lock.mode !== 'exclusive'
          ) {
            return Object.freeze({
              kind: 'UNCONFIRMED',
            });
          }

          entered = true;

          try {
            const value = await operation();

            if (!this.isAvailable()) {
              return Object.freeze({ kind: 'UNCONFIRMED' });
            }

            return Object.freeze({
              kind: 'COMPLETED',
              value,
            });
          } catch {
            return Object.freeze({
              kind: 'UNCONFIRMED',
            });
          }
        },
      );
    } catch {
      return Object.freeze({
        kind: entered
          ? 'UNCONFIRMED'
          : 'UNAVAILABLE',
      });
    } finally {
      this.#running = false;
    }
  }
}
