import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  AutomaticSessionInspectionResult,
} from '../services/automatic-session-inspection.service';

import {
  BrowserSessionInspectionQueue,
} from './browser-session-inspection-queue';

describe('Browser session inspection notification queue', () => {
  const inspect = vi.fn<
    (revision: bigint) =>
      Promise<AutomaticSessionInspectionResult>
  >();

  let queue: BrowserSessionInspectionQueue;

  beforeEach(() => {
    vi.useFakeTimers();
    inspect.mockReset();
    inspect.mockResolvedValue('PRESERVED');

    queue = new BrowserSessionInspectionQueue(
      inspect,
    );
  });

  afterEach(() => {
    queue.dispose();
    vi.useRealTimers();
  });

  async function advance(ms: number) {
    await vi.advanceTimersByTimeAsync(ms);
  }

  it('does not inspect revision zero', async () => {
    queue.notify(0n);

    await advance(1000);

    expect(inspect).not.toHaveBeenCalled();
  });

  it('does not inspect negative revisions', async () => {
    queue.notify(-1n);

    await advance(1000);

    expect(inspect).not.toHaveBeenCalled();
  });

  it('debounces a notification', async () => {
    queue.notify(1n);

    await advance(199);

    expect(inspect).not.toHaveBeenCalled();

    await advance(1);

    expect(inspect).toHaveBeenCalledExactlyOnceWith(
      1n,
    );
  });

  it('coalesces a burst into the latest revision', async () => {
    queue.notify(1n);

    await advance(100);

    queue.notify(2n);
    queue.notify(3n);

    await advance(200);

    expect(inspect).toHaveBeenCalledExactlyOnceWith(
      3n,
    );
  });

  it('ignores duplicate revisions after completion', async () => {
    queue.notify(1n);

    await advance(200);

    queue.notify(1n);

    await advance(1000);

    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it('ignores older notifications', async () => {
    queue.notify(4n);
    queue.notify(3n);

    await advance(200);

    expect(inspect).toHaveBeenCalledExactlyOnceWith(
      4n,
    );
  });

  it('performs exactly one delayed retry for BUSY', async () => {
    inspect.mockResolvedValue('BUSY');

    queue.notify(1n);

    await advance(200);

    expect(inspect).toHaveBeenCalledTimes(1);

    await advance(349);

    expect(inspect).toHaveBeenCalledTimes(1);

    await advance(1);

    expect(inspect).toHaveBeenCalledTimes(2);

    await advance(10000);

    expect(inspect).toHaveBeenCalledTimes(2);
  });

  it('stops after a successful BUSY retry', async () => {
    inspect
      .mockResolvedValueOnce('BUSY')
      .mockResolvedValueOnce('PRESERVED');

    queue.notify(1n);

    await advance(10000);

    expect(inspect).toHaveBeenCalledTimes(2);
  });

  it('supersedes an old pending retry', async () => {
    inspect.mockResolvedValueOnce('BUSY');

    queue.notify(1n);

    await advance(200);

    queue.notify(2n);

    await advance(1000);

    expect(inspect.mock.calls).toEqual([
      [1n],
      [2n],
    ]);
  });

  it.each([
    'UNCONFIRMED',
    'SUPERSEDED',
    'NOT_ELIGIBLE',
    'REVOKED',
    'PRESERVED',
  ] as const)(
    'does not retry result %s',
    async result => {
      inspect.mockResolvedValue(result);

      queue.notify(1n);

      await advance(10000);

      expect(inspect).toHaveBeenCalledTimes(1);
    },
  );

  it('does not retry unexpected failure', async () => {
    inspect.mockRejectedValue(
      new Error('Unavailable'),
    );

    queue.notify(1n);

    await advance(10000);

    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it('never overlaps in-flight inspections', async () => {
    let finish:
      (result: AutomaticSessionInspectionResult) =>
        void = () => {};

    inspect.mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      }),
    );

    queue.notify(1n);

    await advance(200);

    queue.notify(2n);
    queue.notify(3n);

    await advance(1000);

    expect(inspect).toHaveBeenCalledTimes(1);

    finish('PRESERVED');

    await advance(200);

    expect(inspect.mock.calls).toEqual([
      [1n],
      [3n],
    ]);
  });

  it('does not retry an in-flight BUSY result superseded by a new event', async () => {
    let finish:
      (result: AutomaticSessionInspectionResult) =>
        void = () => {};

    inspect.mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      }),
    );

    queue.notify(1n);

    await advance(200);

    queue.notify(2n);

    finish('BUSY');

    await advance(1000);

    expect(inspect.mock.calls).toEqual([
      [1n],
      [2n],
    ]);
  });

  it('cancels pending work on disposal', async () => {
    queue.notify(1n);

    queue.dispose();

    await advance(1000);

    expect(inspect).not.toHaveBeenCalled();
  });

  it('cancels scheduled BUSY retry on disposal', async () => {
    inspect.mockResolvedValue('BUSY');

    queue.notify(1n);

    await advance(200);

    queue.dispose();

    await advance(1000);

    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it('ignores notifications after disposal', async () => {
    queue.dispose();

    queue.notify(100n);

    await advance(1000);

    expect(inspect).not.toHaveBeenCalled();
  });

  it('does not schedule work after disposal during inspection', async () => {
    let finish:
      (result: AutomaticSessionInspectionResult) =>
        void = () => {};

    inspect.mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      }),
    );

    queue.notify(1n);

    await advance(200);

    queue.notify(2n);

    queue.dispose();

    finish('BUSY');

    await advance(1000);

    expect(inspect).toHaveBeenCalledTimes(1);
  });
});
