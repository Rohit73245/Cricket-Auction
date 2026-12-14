import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  EmailVerificationLifecycle,
} from './email-verification-lifecycle';

import type {
  EmailVerificationWorkflowResult,
} from './email-verification-workflow.service';

const TOKEN = 'A'.repeat(43);

function deferred() {
  let resolve!: (
    result: EmailVerificationWorkflowResult,
  ) => void;

  let reject!: (error: unknown) => void;

  const promise =
    new Promise<EmailVerificationWorkflowResult>(
      (res, rej) => {
        resolve = res;
        reject = rej;
      },
    );

  return { promise, resolve, reject };
}

function setup() {
  const executor = {
    verify: vi.fn(),
  };

  const publish = vi.fn();

  const lifecycle = new EmailVerificationLifecycle(
    executor,
    publish,
  );

  return { executor, publish, lifecycle };
}

describe('EmailVerificationLifecycle', () => {
  it('starts idle without publishing or submitting', () => {
    const { lifecycle, executor, publish } = setup();

    expect(lifecycle.state).toBe('IDLE');
    expect(executor.verify).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it.each([
    'VERIFIED',
    'INVALID_LINK',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'UNCONFIRMED',
    'INVALID_RESPONSE',
    'BUSY',
  ] as const)(
    'publishes safe outcome %s',
    async kind => {
      const { lifecycle, executor, publish } = setup();

      executor.verify.mockResolvedValue({ kind });

      await lifecycle.start(TOKEN);

      expect(lifecycle.state).toBe(kind);

      expect(publish.mock.calls).toEqual([
        ['VERIFYING'],
        [kind],
      ]);

      expect(executor.verify)
        .toHaveBeenCalledExactlyOnceWith(TOKEN);
    },
  );

  it.each([
    null,
    undefined,
    false,
    123,
    {},
    [],
    '',
    'invalid',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + 'B',
    '#token=' + TOKEN,
  ])('rejects malformed input', async token => {
    const { lifecycle, executor, publish } = setup();

    await lifecycle.start(token);

    expect(lifecycle.state).toBe('INVALID_LINK');

    expect(publish.mock.calls).toEqual([
      ['INVALID_LINK'],
    ]);

    expect(executor.verify).not.toHaveBeenCalled();
  });

  it('blocks repeated starts during verification', async () => {
    const { lifecycle, executor, publish } = setup();

    const pending = deferred();

    executor.verify.mockReturnValue(pending.promise);

    const first = lifecycle.start(TOKEN);

    await lifecycle.start(TOKEN);
    await lifecycle.start('B'.repeat(42) + 'A');

    expect(executor.verify).toHaveBeenCalledTimes(1);

    expect(lifecycle.state).toBe('VERIFYING');

    pending.resolve({ kind: 'VERIFIED' });

    await first;

    expect(publish.mock.calls).toEqual([
      ['VERIFYING'],
      ['VERIFIED'],
    ]);
  });

  it.each([
    'VERIFIED',
    'INVALID_LINK',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'UNCONFIRMED',
    'INVALID_RESPONSE',
    'BUSY',
  ] as const)(
    'blocks repeated starts after %s',
    async kind => {
      const { lifecycle, executor } = setup();

      executor.verify.mockResolvedValue({ kind });

      await lifecycle.start(TOKEN);
      await lifecycle.start(TOKEN);

      expect(executor.verify).toHaveBeenCalledTimes(1);
      expect(lifecycle.state).toBe(kind);
    },
  );

  it('does not submit after invalid initial input', async () => {
    const { lifecycle, executor } = setup();

    await lifecycle.start('invalid');
    await lifecycle.start(TOKEN);

    expect(executor.verify).not.toHaveBeenCalled();
  });

  it('does not start after destruction', async () => {
    const { lifecycle, executor, publish } = setup();

    lifecycle.destroy();

    await lifecycle.start(TOKEN);

    expect(lifecycle.state).toBe('DESTROYED');
    expect(executor.verify).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it.each([
    'VERIFIED',
    'INVALID_LINK',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'UNCONFIRMED',
    'INVALID_RESPONSE',
    'BUSY',
  ] as const)(
    'suppresses late %s after destruction',
    async kind => {
      const { lifecycle, executor, publish } = setup();

      const pending = deferred();

      executor.verify.mockReturnValue(pending.promise);

      const request = lifecycle.start(TOKEN);

      lifecycle.destroy();

      pending.resolve({ kind });

      await request;

      expect(lifecycle.state).toBe('DESTROYED');

      expect(publish.mock.calls).toEqual([
        ['VERIFYING'],
      ]);
    },
  );

  it('suppresses late rejected promises', async () => {
    const { lifecycle, executor, publish } = setup();

    const pending = deferred();

    executor.verify.mockReturnValue(pending.promise);

    const request = lifecycle.start(TOKEN);

    lifecycle.destroy();

    pending.reject(new Error('private information'));

    await request;

    expect(lifecycle.state).toBe('DESTROYED');

    expect(publish.mock.calls).toEqual([
      ['VERIFYING'],
    ]);
  });

  it('handles unexpected executor rejection', async () => {
    const { lifecycle, executor, publish } = setup();

    executor.verify.mockRejectedValue(
      new Error('private information'),
    );

    await lifecycle.start(TOKEN);

    expect(lifecycle.state).toBe('UNCONFIRMED');

    expect(publish.mock.calls).toEqual([
      ['VERIFYING'],
      ['UNCONFIRMED'],
    ]);
  });

  it.each([
    null,
    undefined,
    {},
    { kind: 'UNKNOWN' },
    { kind: 'DESTROYED' },
    { verified: true },
  ])('rejects unexpected outcomes', async result => {
    const { lifecycle, executor } = setup();

    executor.verify.mockResolvedValue(result);

    await lifecycle.start(TOKEN);

    expect(lifecycle.state).toBe('UNCONFIRMED');
  });

  it('does not submit if destroyed by a synchronous observer', async () => {
    const executor = {
      verify: vi.fn(),
    };

    const lifecycle = new EmailVerificationLifecycle(
      executor,
      state => {
        if (state === 'VERIFYING') {
          lifecycle.destroy();
        }
      },
    );

    await lifecycle.start(TOKEN);

    expect(lifecycle.state).toBe('DESTROYED');
    expect(executor.verify).not.toHaveBeenCalled();
  });

  it('destruction is idempotent', () => {
    const { lifecycle, publish } = setup();

    lifecycle.destroy();
    lifecycle.destroy();

    expect(lifecycle.state).toBe('DESTROYED');
    expect(publish).not.toHaveBeenCalled();
  });

  it('does not publish credentials', async () => {
    const { lifecycle, executor, publish } = setup();

    executor.verify.mockResolvedValue({
      kind: 'VERIFIED',
    });

    await lifecycle.start(TOKEN);

    expect(
      JSON.stringify(publish.mock.calls),
    ).not.toContain(TOKEN);
  });
});
