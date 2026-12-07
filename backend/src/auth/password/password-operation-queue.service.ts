import {
  Injectable,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';

import { performance } from 'node:perf_hooks';

import {
  PASSWORD_HASH_POLICY,
} from './password-hash.policy.js';

interface WaitingOperation {
  deadline: number;
  timer?: ReturnType<typeof setTimeout>;
  start: () => void;
  reject: (error: Error) => void;
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication temporarily unavailable. Please try again.',
  );
}

@Injectable()
export class PasswordOperationQueueService
  implements OnModuleDestroy {
  private activeOperations = 0;

  private closing = false;

  private shutdownPromise?: Promise<void>;

  private finishShutdown?: () => void;

  private static readonly SHUTDOWN_WAIT_MS = 5000;

  private readonly waiting: WaitingOperation[] = [];

  run<T>(
    operation: () => Promise<T> | T,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.closing) {
        reject(unavailable());
        return;
      }

      this.drain();

      const start = (): void => {
        this.activeOperations++;

        void Promise.resolve()
          .then(operation)
          .then(
            result => {
              this.release();
              resolve(result);
            },
            error => {
              this.release();
              reject(error);
            },
          );
      };

      if (
        this.activeOperations <
          PASSWORD_HASH_POLICY.maxConcurrentOperations &&
        this.waiting.length === 0
      ) {
        start();
        return;
      }

      if (
        this.waiting.length >=
        PASSWORD_HASH_POLICY.maxQueuedOperations
      ) {
        reject(unavailable());
        return;
      }

      const entry: WaitingOperation = {
        deadline:
          performance.now() +
          PASSWORD_HASH_POLICY.maxQueueWaitMs,
        start,
        reject,
      };

      entry.timer = setTimeout(() => {
        const index = this.waiting.indexOf(entry);

        if (index === -1) {
          return;
        }

        this.waiting.splice(index, 1);

        entry.reject(unavailable());

        this.drain();
      }, PASSWORD_HASH_POLICY.maxQueueWaitMs);

      this.waiting.push(entry);
    });
  }

  onModuleDestroy(): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }

    this.closing = true;

    for (const entry of this.waiting.splice(0)) {
      clearTimeout(entry.timer);
      entry.reject(unavailable());
    }

    this.shutdownPromise = new Promise<void>(resolve => {
      if (this.activeOperations === 0) {
        resolve();
        return;
      }

      const finish = (): void => {
        clearTimeout(timer);
        this.finishShutdown = undefined;
        resolve();
      };

      const timer = setTimeout(
        finish,
        PasswordOperationQueueService.SHUTDOWN_WAIT_MS,
      );

      this.finishShutdown = finish;
    });

    return this.shutdownPromise;
  }

  private release(): void {
    this.activeOperations--;

    if (this.closing) {
      if (this.activeOperations === 0) {
        this.finishShutdown?.();
      }

      return;
    }

    this.drain();
  }

  private drain(): void {
    if (this.closing) {
      return;
    }

    while (this.waiting.length > 0) {
      const entry = this.waiting[0];

      if (performance.now() >= entry.deadline) {
        this.waiting.shift();

        clearTimeout(entry.timer);

        entry.reject(unavailable());

        continue;
      }

      if (
        this.activeOperations >=
        PASSWORD_HASH_POLICY.maxConcurrentOperations
      ) {
        return;
      }

      this.waiting.shift();

      clearTimeout(entry.timer);

      entry.start();
    }
  }
}
