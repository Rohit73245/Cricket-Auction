import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTH_EMAIL_REQUEST_QUEUE_POLICY,
  AuthEmailRequestQueueService,
  type AuthEmailRequestPurpose,
} from './auth-email-request-queue.service.js';

import { type ForgotPasswordWorkflowService } from './forgot-password-workflow.service.js';

import { type ResendVerificationWorkflowService } from './resend-verification-workflow.service.js';

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<unknown>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

describe('bounded authentication email request queue', () => {
  const request = vi.fn();
  const resend = vi.fn();

  let queue: AuthEmailRequestQueueService;

  beforeEach(() => {
    vi.resetAllMocks();

    request.mockResolvedValue({});
    resend.mockResolvedValue({});

    queue = new AuthEmailRequestQueueService(
      { request } as unknown as ForgotPasswordWorkflowService,
      { resend } as unknown as ResendVerificationWorkflowService,
    );
  });

  afterEach(() => {
    queue.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['FORGOT_PASSWORD', 'RESEND_VERIFICATION'] as const)(
    'admits %s without executing account-dependent work synchronously',
    async (purpose) => {
      expect(queue.enqueue(purpose, 'PLAYER@example.com')).toBe(true);

      expect(request).not.toHaveBeenCalled();
      expect(resend).not.toHaveBeenCalled();

      await turn();

      const worker = purpose === 'FORGOT_PASSWORD' ? request : resend;

      expect(worker).toHaveBeenCalledExactlyOnceWith('player@example.com');
    },
  );

  it.each([null, undefined, {}, [], 123, '', 'invalid-email', 'x'.repeat(255)])(
    'rejects invalid queue input',
    (value) => {
      expect(queue.enqueue('FORGOT_PASSWORD', value)).toBe(false);

      expect(request).not.toHaveBeenCalled();
      expect(resend).not.toHaveBeenCalled();
    },
  );

  it('rejects unsupported request purposes', () => {
    expect(
      queue.enqueue('OTHER' as AuthEmailRequestPurpose, 'player@example.com'),
    ).toBe(false);
  });

  it('enforces capacity before the worker starts', () => {
    for (
      let i = 0;
      i < AUTH_EMAIL_REQUEST_QUEUE_POLICY.capacityPerPurpose;
      i += 1
    ) {
      expect(queue.enqueue('FORGOT_PASSWORD', `player${i}@example.com`)).toBe(
        true,
      );
    }

    expect(queue.enqueue('FORGOT_PASSWORD', 'extra@example.com')).toBe(false);

    expect(request).not.toHaveBeenCalled();
  });

  it('includes active work in the capacity limit', async () => {
    const running = deferred();
    request.mockReturnValueOnce(running.promise);

    expect(queue.enqueue('FORGOT_PASSWORD', 'first@example.com')).toBe(true);

    await turn();

    for (
      let i = 1;
      i < AUTH_EMAIL_REQUEST_QUEUE_POLICY.capacityPerPurpose;
      i += 1
    ) {
      expect(queue.enqueue('FORGOT_PASSWORD', `player${i}@example.com`)).toBe(
        true,
      );
    }

    expect(queue.enqueue('FORGOT_PASSWORD', 'extra@example.com')).toBe(false);

    expect(request).toHaveBeenCalledTimes(1);

    queue.onModuleDestroy();
    running.resolve({});
    await turn();
  });

  it('allows only one active worker per purpose', async () => {
    const first = deferred();
    const second = deferred();

    request.mockReturnValueOnce(first.promise);
    resend.mockReturnValueOnce(second.promise);

    queue.enqueue('FORGOT_PASSWORD', 'one@example.com');
    queue.enqueue('FORGOT_PASSWORD', 'two@example.com');

    queue.enqueue('RESEND_VERIFICATION', 'three@example.com');
    queue.enqueue('RESEND_VERIFICATION', 'four@example.com');

    await turn();

    expect(request).toHaveBeenCalledTimes(1);
    expect(resend).toHaveBeenCalledTimes(1);

    await turn();

    expect(request).toHaveBeenCalledTimes(1);
    expect(resend).toHaveBeenCalledTimes(1);

    first.resolve({});
    second.resolve({});

    await turn();
    await turn();

    expect(request).toHaveBeenCalledTimes(2);
    expect(resend).toHaveBeenCalledTimes(2);
  });

  it('isolates queue capacity between request purposes', async () => {
    const running = deferred();

    request.mockReturnValueOnce(running.promise);

    for (
      let i = 0;
      i < AUTH_EMAIL_REQUEST_QUEUE_POLICY.capacityPerPurpose;
      i += 1
    ) {
      queue.enqueue('FORGOT_PASSWORD', `player${i}@example.com`);
    }

    expect(queue.enqueue('FORGOT_PASSWORD', 'overflow@example.com')).toBe(
      false,
    );

    expect(
      queue.enqueue('RESEND_VERIFICATION', 'verification@example.com'),
    ).toBe(true);

    await turn();

    expect(request).toHaveBeenCalledTimes(1);

    expect(resend).toHaveBeenCalledExactlyOnceWith('verification@example.com');

    queue.onModuleDestroy();
    running.resolve({});
    await turn();
  });

  it('processes separately admitted requests in FIFO order', async () => {
    const running = deferred();

    request.mockReturnValueOnce(running.promise);

    queue.enqueue('FORGOT_PASSWORD', 'first@example.com');
    queue.enqueue('FORGOT_PASSWORD', 'second@example.com');
    queue.enqueue('FORGOT_PASSWORD', 'third@example.com');

    await turn();

    expect(request).toHaveBeenCalledTimes(1);

    running.resolve({});

    await turn();
    await turn();
    await turn();

    expect(request.mock.calls).toEqual([
      ['first@example.com'],
      ['second@example.com'],
      ['third@example.com'],
    ]);
  });

  it('does not retry a failed job and continues subsequent work', async () => {
    request.mockRejectedValueOnce(new Error('synthetic delivery failure'));

    queue.enqueue('FORGOT_PASSWORD', 'first@example.com');
    queue.enqueue('FORGOT_PASSWORD', 'second@example.com');

    await turn();
    await turn();
    await turn();

    expect(request.mock.calls).toEqual([
      ['first@example.com'],
      ['second@example.com'],
    ]);
  });

  it('does not expose queue saturation through workflow calls', async () => {
    const running = deferred();

    request.mockReturnValueOnce(running.promise);

    for (
      let i = 0;
      i < AUTH_EMAIL_REQUEST_QUEUE_POLICY.capacityPerPurpose;
      i += 1
    ) {
      queue.enqueue('FORGOT_PASSWORD', 'same@example.com');
    }

    expect(queue.enqueue('FORGOT_PASSWORD', 'unprocessed@example.com')).toBe(
      false,
    );

    await turn();

    expect(request).toHaveBeenCalledTimes(1);

    queue.onModuleDestroy();
    running.resolve({});
    await turn();

    expect(request).not.toHaveBeenCalledWith('unprocessed@example.com');
  });

  it('discards pending requests at the maximum waiting age', async () => {
    vi.useFakeTimers({
      toFake: ['performance'],
    });

    const before = performance.now();

    expect(queue.enqueue('FORGOT_PASSWORD', 'expired@example.com')).toBe(true);

    vi.advanceTimersByTime(AUTH_EMAIL_REQUEST_QUEUE_POLICY.maxWaitingTimeMs);

    expect(performance.now() - before).toBeGreaterThanOrEqual(
      AUTH_EMAIL_REQUEST_QUEUE_POLICY.maxWaitingTimeMs,
    );

    await turn();

    expect(request).not.toHaveBeenCalled();
  });

  it('permits pending requests immediately before the waiting deadline', async () => {
    vi.useFakeTimers({
      toFake: ['performance'],
    });

    const before = performance.now();

    expect(queue.enqueue('FORGOT_PASSWORD', 'valid@example.com')).toBe(true);

    vi.advanceTimersByTime(
      AUTH_EMAIL_REQUEST_QUEUE_POLICY.maxWaitingTimeMs - 1,
    );

    expect(performance.now() - before).toBe(
      AUTH_EMAIL_REQUEST_QUEUE_POLICY.maxWaitingTimeMs - 1,
    );

    await turn();

    expect(request).toHaveBeenCalledExactlyOnceWith('valid@example.com');
  });

  it('drops pending work and rejects new admission after shutdown', async () => {
    queue.enqueue('FORGOT_PASSWORD', 'pending@example.com');
    queue.enqueue('RESEND_VERIFICATION', 'pending@example.com');

    queue.onModuleDestroy();
    queue.onModuleDestroy();

    expect(queue.enqueue('FORGOT_PASSWORD', 'new@example.com')).toBe(false);

    await turn();

    expect(request).not.toHaveBeenCalled();
    expect(resend).not.toHaveBeenCalled();
  });

  it('does not start another job after active work completes during shutdown', async () => {
    const running = deferred();

    request.mockReturnValueOnce(running.promise);

    queue.enqueue('FORGOT_PASSWORD', 'active@example.com');
    queue.enqueue('FORGOT_PASSWORD', 'pending@example.com');

    await turn();

    queue.onModuleDestroy();

    running.resolve({});

    await turn();
    await turn();

    expect(request).toHaveBeenCalledExactlyOnceWith('active@example.com');
  });
});
