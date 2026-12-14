import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ResetPasswordLifecycle,
  type ResetPasswordPageState,
} from './reset-password-lifecycle';

import type {
  ResetPasswordWorkflowResult,
} from './reset-password-workflow.service';

const TOKEN = 'A'.repeat(43);
const SECOND_TOKEN = 'B'.repeat(42) + 'A';
const PASSWORD = 'NewPassword123!';

describe('ResetPasswordLifecycle', () => {
  let lifecycle: ResetPasswordLifecycle;

  const executor = {
    reset: vi.fn(),
  };

  const publish = vi.fn();

  beforeEach(() => {
    executor.reset.mockReset();
    publish.mockReset();

    executor.reset.mockResolvedValue({
      kind: 'RESET',
    });

    lifecycle = new ResetPasswordLifecycle(
      executor,
      publish,
    );
  });

  it('starts idle without submitting', () => {
    expect(lifecycle.state).toBe('IDLE');
    expect(executor.reset).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('accepts a canonical token without consuming it', () => {
    lifecycle.initialize(TOKEN);

    expect(lifecycle.state).toBe('READY');
    expect(publish).toHaveBeenCalledWith('READY');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    false,
    123,
    {},
    [],
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + 'B',
    TOKEN + ' ',
    '#token=' + TOKEN,
  ])('rejects malformed tokens', async token => {
    lifecycle.initialize(token);

    expect(lifecycle.state).toBe('INVALID_LINK');

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(executor.reset).not.toHaveBeenCalled();
  });

  it('does not submit before initialization', async () => {
    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('IDLE');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it('does not replace the original token', async () => {
    lifecycle.initialize(TOKEN);
    lifecycle.initialize(SECOND_TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(executor.reset).toHaveBeenCalledWith(
      TOKEN,
      PASSWORD,
      PASSWORD,
    );
  });

  it('does not recover an invalid initial link', async () => {
    lifecycle.initialize(null);
    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('INVALID_LINK');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    123,
    '',
    '1234567',
    ' '.repeat(8),
    'a'.repeat(129),
    'password\n123',
    'password\uD800123',
  ])('rejects invalid passwords locally', async password => {
    lifecycle.initialize(TOKEN);

    await lifecycle.submit(password, password);

    expect(lifecycle.state).toBe('INVALID_PASSWORD');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    123,
    '',
    PASSWORD + ' ',
    PASSWORD.toLowerCase(),
    'DifferentPassword123!',
  ])('rejects mismatched confirmation locally', async confirmation => {
    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, confirmation);

    expect(lifecycle.state).toBe('PASSWORD_MISMATCH');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it('permits correction before dispatch', async () => {
    lifecycle.initialize(TOKEN);

    await lifecycle.submit('short', 'short');

    expect(lifecycle.state).toBe('INVALID_PASSWORD');

    await lifecycle.submit(PASSWORD, 'different');

    expect(lifecycle.state).toBe('PASSWORD_MISMATCH');

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('RESET');
    expect(executor.reset).toHaveBeenCalledTimes(1);
  });

  it('publishes the exact successful transition sequence', async () => {
    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(publish.mock.calls).toEqual([
      ['READY'],
      ['SUBMITTING'],
      ['RESET'],
    ]);
  });

  it('preserves valid password whitespace', async () => {
    const password = '  Password123!  ';

    lifecycle.initialize(TOKEN);

    await lifecycle.submit(password, password);

    expect(executor.reset).toHaveBeenCalledWith(
      TOKEN,
      password,
      password,
    );
  });

  it('blocks simultaneous submissions', async () => {
    let resolve!: (
      result: ResetPasswordWorkflowResult,
    ) => void;

    executor.reset.mockReturnValue(
      new Promise<ResetPasswordWorkflowResult>(
        done => { resolve = done; },
      ),
    );

    lifecycle.initialize(TOKEN);

    const first = lifecycle.submit(
      PASSWORD,
      PASSWORD,
    );

    expect(lifecycle.state).toBe('SUBMITTING');

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(executor.reset).toHaveBeenCalledTimes(1);

    resolve({ kind: 'RESET' });

    await first;

    expect(lifecycle.state).toBe('RESET');
  });

  it.each([
    'RESET',
    'INVALID_LINK',
    'RATE_LIMITED',
    'UNAVAILABLE',
    'UNCONFIRMED',
    'INVALID_RESPONSE',
    'BUSY',
  ] as const)(
    'prevents reuse after %s',
    async kind => {
      executor.reset.mockResolvedValue({ kind });

      lifecycle.initialize(TOKEN);

      await lifecycle.submit(PASSWORD, PASSWORD);

      expect(lifecycle.state).toBe(kind);

      lifecycle.initialize(SECOND_TOKEN);

      await lifecycle.submit(PASSWORD, PASSWORD);

      expect(executor.reset).toHaveBeenCalledTimes(1);
      expect(lifecycle.state).toBe(kind);
    },
  );

  it.each([
    null,
    undefined,
    {},
    { kind: 'UNKNOWN' },
    { kind: 'INVALID_PASSWORD' },
    { kind: 'PASSWORD_MISMATCH' },
  ])('fails closed for unexpected outcomes', async outcome => {
    executor.reset.mockResolvedValue(outcome);

    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('UNCONFIRMED');

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(executor.reset).toHaveBeenCalledTimes(1);
  });

  it('handles rejected executor promises without replay', async () => {
    executor.reset.mockRejectedValue(
      new Error('private information'),
    );

    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('UNCONFIRMED');

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(executor.reset).toHaveBeenCalledTimes(1);
  });

  it('handles synchronous executor failures', async () => {
    executor.reset.mockImplementation(() => {
      throw new Error('private information');
    });

    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('UNCONFIRMED');
    expect(executor.reset).toHaveBeenCalledTimes(1);
  });

  it('discards the token when abandoned before submission', async () => {
    lifecycle.initialize(TOKEN);
    lifecycle.destroy();

    lifecycle.initialize(SECOND_TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('DESTROYED');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it('cannot initialize after destruction', async () => {
    lifecycle.destroy();
    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('DESTROYED');
    expect(publish).not.toHaveBeenCalled();
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it('discards the link after abandoned validation errors', async () => {
    lifecycle.initialize(TOKEN);

    await lifecycle.submit('short', 'short');

    lifecycle.destroy();

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('DESTROYED');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it.each([
    'RESET',
    'INVALID_LINK',
    'UNCONFIRMED',
    'UNAVAILABLE',
  ] as const)(
    'suppresses late %s after destruction',
    async kind => {
      let resolve!: (
        result: ResetPasswordWorkflowResult,
      ) => void;

      executor.reset.mockReturnValue(
        new Promise<ResetPasswordWorkflowResult>(
          done => { resolve = done; },
        ),
      );

      lifecycle.initialize(TOKEN);

      const pending = lifecycle.submit(
        PASSWORD,
        PASSWORD,
      );

      lifecycle.destroy();

      publish.mockClear();

      resolve({ kind });

      await pending;

      expect(lifecycle.state).toBe('DESTROYED');
      expect(publish).not.toHaveBeenCalled();
      expect(executor.reset).toHaveBeenCalledTimes(1);
    },
  );

  it('suppresses late rejection after destruction', async () => {
    let reject!: (error: unknown) => void;

    executor.reset.mockReturnValue(
      new Promise<ResetPasswordWorkflowResult>(
        (_, fail) => { reject = fail; },
      ),
    );

    lifecycle.initialize(TOKEN);

    const pending = lifecycle.submit(
      PASSWORD,
      PASSWORD,
    );

    lifecycle.destroy();
    publish.mockClear();

    reject(new Error('private information'));

    await pending;

    expect(lifecycle.state).toBe('DESTROYED');
    expect(publish).not.toHaveBeenCalled();
  });

  it('prevents dispatch if the submitting observer destroys the page', async () => {
    lifecycle = new ResetPasswordLifecycle(
      executor,
      (state: ResetPasswordPageState) => {
        if (state === 'SUBMITTING') {
          lifecycle.destroy();
        }
      },
    );

    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('DESTROYED');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it('prevents dispatch if the ready observer destroys the page', async () => {
    lifecycle = new ResetPasswordLifecycle(
      executor,
      (state: ResetPasswordPageState) => {
        if (state === 'READY') {
          lifecycle.destroy();
        }
      },
    );

    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    expect(lifecycle.state).toBe('DESTROYED');
    expect(executor.reset).not.toHaveBeenCalled();
  });

  it('never publishes credentials', async () => {
    lifecycle.initialize(TOKEN);

    await lifecycle.submit(PASSWORD, PASSWORD);

    const published = JSON.stringify(
      publish.mock.calls,
    );

    expect(published).not.toContain(TOKEN);
    expect(published).not.toContain(PASSWORD);
  });

  it('supports repeated destruction safely', () => {
    lifecycle.initialize(TOKEN);

    lifecycle.destroy();
    lifecycle.destroy();

    expect(lifecycle.state).toBe('DESTROYED');
  });
});
