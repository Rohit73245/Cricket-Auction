import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';

import { normalizeEmail } from '../validation/account-validation.policy.js';

import { ForgotPasswordWorkflowService } from './forgot-password-workflow.service.js';

import { ResendVerificationWorkflowService } from './resend-verification-workflow.service.js';

export const AUTH_EMAIL_REQUEST_QUEUE_POLICY = Object.freeze({
  capacityPerPurpose: 16,
  concurrencyPerPurpose: 1,
  maxWaitingTimeMs: 60_000,
});

export type AuthEmailRequestPurpose = 'FORGOT_PASSWORD' | 'RESEND_VERIFICATION';

interface PendingRequest {
  readonly email: string;
  readonly queuedAt: number;
}

interface QueueLane {
  readonly pending: PendingRequest[];
  active: number;
  scheduled: ReturnType<typeof setImmediate> | null;
}

function createLane(): QueueLane {
  return {
    pending: [],
    active: 0,
    scheduled: null,
  };
}

/**
 * Process-local bounded admission for public email requests.
 *
 * Admission performs no account lookup, account-specific
 * rate limiting, token issuance or SMTP delivery.
 *
 * All existing account and issuance security checks remain
 * inside the original workflows.
 *
 * Queue admission results must never be serialized into
 * public HTTP responses.
 *
 * No raw tokens, passwords, cookies or session credentials
 * are accepted by the queue.
 */
@Injectable()
export class AuthEmailRequestQueueService implements OnModuleDestroy {
  private readonly logger = new Logger(AuthEmailRequestQueueService.name);

  readonly #forgot = createLane();
  readonly #resend = createLane();

  #closed = false;

  constructor(
    @Inject(ForgotPasswordWorkflowService)
    private readonly forgotWorkflow: ForgotPasswordWorkflowService,

    @Inject(ResendVerificationWorkflowService)
    private readonly resendWorkflow: ResendVerificationWorkflowService,
  ) {}

  enqueue(purpose: AuthEmailRequestPurpose, presentedEmail: unknown): boolean {
    if (
      this.#closed ||
      (purpose !== 'FORGOT_PASSWORD' && purpose !== 'RESEND_VERIFICATION') ||
      typeof presentedEmail !== 'string' ||
      presentedEmail.length > 254
    ) {
      return false;
    }

    const email = normalizeEmail(presentedEmail);

    if (email === null) {
      return false;
    }

    const lane = this.lane(purpose);

    if (
      lane.pending.length + lane.active >=
      AUTH_EMAIL_REQUEST_QUEUE_POLICY.capacityPerPurpose
    ) {
      return false;
    }

    lane.pending.push({
      email,
      queuedAt: performance.now(),
    });

    // Never start account-dependent work synchronously
    // from the HTTP request handler.
    this.schedule(purpose, lane);

    return true;
  }

  private lane(purpose: AuthEmailRequestPurpose): QueueLane {
    return purpose === 'FORGOT_PASSWORD' ? this.#forgot : this.#resend;
  }

  private schedule(purpose: AuthEmailRequestPurpose, lane: QueueLane): void {
    if (
      this.#closed ||
      lane.scheduled !== null ||
      lane.pending.length === 0 ||
      lane.active >= AUTH_EMAIL_REQUEST_QUEUE_POLICY.concurrencyPerPurpose
    ) {
      return;
    }

    lane.scheduled = setImmediate(() => {
      lane.scheduled = null;

      if (this.#closed) {
        return;
      }

      this.drain(purpose, lane);
    });
  }

  private drain(purpose: AuthEmailRequestPurpose, lane: QueueLane): void {
    if (
      this.#closed ||
      lane.active >= AUTH_EMAIL_REQUEST_QUEUE_POLICY.concurrencyPerPurpose
    ) {
      return;
    }

    while (lane.pending.length > 0) {
      const request = lane.pending.shift();

      if (request === undefined) {
        return;
      }

      const age = performance.now() - request.queuedAt;

      if (
        !Number.isFinite(age) ||
        age < 0 ||
        age >= AUTH_EMAIL_REQUEST_QUEUE_POLICY.maxWaitingTimeMs
      ) {
        // Never execute stale pending requests.
        continue;
      }

      lane.active += 1;

      // execute() handles workflow failures internally.
      void this.execute(purpose, lane, request.email);

      return;
    }
  }

  private async execute(
    purpose: AuthEmailRequestPurpose,
    lane: QueueLane,
    email: string,
  ): Promise<void> {
    try {
      if (purpose === 'FORGOT_PASSWORD') {
        await this.forgotWorkflow.request(email);
      } else {
        await this.resendWorkflow.resend(email);
      }
    } catch {
      // Never log email addresses, tokens or raw exceptions.
      try {
        this.logger.warn(
          'An authentication email request could not be completed.',
        );
      } catch {
        // Logging failure must not prevent worker release.
      }
    } finally {
      lane.active -= 1;

      // A failed job is never automatically retried.
      // Continue only with separately admitted requests.
      this.schedule(purpose, lane);
    }
  }

  onModuleDestroy(): void {
    if (this.#closed) {
      return;
    }

    this.#closed = true;

    for (const lane of [this.#forgot, this.#resend]) {
      if (lane.scheduled !== null) {
        clearImmediate(lane.scheduled);
        lane.scheduled = null;
      }

      // Pending requests are intentionally nondurable.
      lane.pending.length = 0;
    }

    // An already-started workflow is not falsely cancelled.
    // No new work may start after shutdown.
  }
}
