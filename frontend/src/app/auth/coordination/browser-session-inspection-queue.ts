import type { AutomaticSessionInspectionResult } from '../services/automatic-session-inspection.service';

interface PendingInspection {
  readonly revision: bigint;
  readonly retried: boolean;
  readonly scheduled?: boolean;
}

/**
 * Coalesces non-authoritative browser notifications.
 *
 * Notifications never authorize authentication changes.
 * Only the independent inspection workflow can do so.
 *
 * At most one inspection runs at a time.
 * Only BUSY permits one bounded retry.
 */
export class BrowserSessionInspectionQueue {
  #latest = 0n;
  #nextProbeAt = 0;

  #pending: PendingInspection | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;

  #running = false;
  #disposed = false;

  constructor(
    private readonly inspect: (
      revision: bigint,
      scheduled?: boolean,
    ) => Promise<AutomaticSessionInspectionResult>,
  ) {}

  notify(revision: bigint): void {
    if (this.#disposed || typeof revision !== 'bigint' || revision <= this.#latest) {
      return;
    }

    this.#latest = revision;

    this.#pending = Object.freeze({
      revision,
      retried: false,
    });

    if (!this.#running) {
      this.schedule(200);
    }
  }

  /** Coalesce independent browser probes, including revision zero. */
  probe(revision: bigint): void {
    if (
      this.#disposed ||
      this.#running ||
      this.#pending !== null ||
      typeof revision !== 'bigint' ||
      revision < this.#latest ||
      performance.now() < this.#nextProbeAt
    )
      return;
    this.#nextProbeAt = performance.now() + 15000;
    this.#pending = Object.freeze({ revision, retried: false, scheduled: true });
    this.schedule(200);
  }

  private schedule(delay: number): void {
    if (this.#disposed || this.#running || this.#pending === null) {
      return;
    }

    if (this.#timer !== null) {
      clearTimeout(this.#timer);
    }

    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.drain();
    }, delay);
  }

  private async drain(): Promise<void> {
    if (this.#disposed || this.#running || this.#pending === null) {
      return;
    }

    const pending = this.#pending;

    this.#pending = null;
    this.#running = true;

    let retry = false;

    try {
      if (!pending.scheduled) {
        this.#nextProbeAt = Math.max(this.#nextProbeAt, performance.now() + 15000);
      }
      const result = pending.scheduled
        ? await this.inspect(pending.revision, true)
        : await this.inspect(pending.revision);
      if (result === 'UNCONFIRMED') {
        this.#nextProbeAt = performance.now() + 60000;
      }

      if (
        !this.#disposed &&
        result === 'BUSY' &&
        !pending.scheduled &&
        !pending.retried &&
        this.#latest === pending.revision &&
        this.#pending === null
      ) {
        this.#pending = Object.freeze({
          revision: pending.revision,
          retried: true,
        });

        retry = true;
      }
    } catch {
      this.#nextProbeAt = performance.now() + 60000;
      // Unexpected failure cannot authorize another
      // inspection or release any restriction.
    } finally {
      this.#running = false;

      if (!this.#disposed) {
        this.schedule(retry ? 350 : 200);
      }
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#pending = null;

    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}
