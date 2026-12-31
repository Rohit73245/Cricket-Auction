import { describe, expect, it, vi } from 'vitest';

import {
  FreshSquadTimerOrchestrator,
} from './fresh-squad-timer-orchestrator.js';

function fixture() {
  const order: string[] = [];

  const processors = {
    bidding: vi.fn(async () => {
      order.push('BIDDING');
      return 'bid-result';
    }),
    preparation: vi.fn(async () => {
      order.push('SET_PREPARATION');
      return 'preparation-result';
    }),
    finalReview: vi.fn(async () => {
      order.push('FINAL_REVIEW');
      return 'closure-result';
    }),
  };

  return {
    order,
    processors,
    orchestrator: new FreshSquadTimerOrchestrator(processors),
  };
}

describe('Internal Fresh Squad timer orchestration', () => {
  it('runs processors in deterministic lifecycle order', async () => {
    const f = fixture();

    await f.orchestrator.run();

    expect(f.order).toEqual([
      'BIDDING',
      'SET_PREPARATION',
      'FINAL_REVIEW',
    ]);
  });

  it('preserves processor results', async () => {
    const f = fixture();

    expect(await f.orchestrator.run()).toEqual({
      kind: 'PROCESSED',
      outcomes: [
        {
          stage: 'BIDDING',
          kind: 'PROCESSED',
          result: 'bid-result',
        },
        {
          stage: 'SET_PREPARATION',
          kind: 'PROCESSED',
          result: 'preparation-result',
        },
        {
          stage: 'FINAL_REVIEW',
          kind: 'PROCESSED',
          result: 'closure-result',
        },
      ],
    });
  });

  it.each([
    ['bidding', 'BIDDING', 0],
    ['preparation', 'SET_PREPARATION', 1],
    ['finalReview', 'FINAL_REVIEW', 2],
  ] as const)(
    'isolates failure in %s',
    async (processor, stage, index) => {
      const f = fixture();
      const error = new Error('processor failure');

      f.processors[processor].mockRejectedValueOnce(error);

      const result = await f.orchestrator.run();

      expect(result.kind).toBe('PROCESSED');

      if (result.kind !== 'PROCESSED') {
        throw new Error('Unexpected busy cycle');
      }

      expect(result.outcomes[index]).toEqual({
        stage,
        kind: 'FAILED',
        error,
      });

      expect(result.outcomes).toHaveLength(3);

      for (const fn of Object.values(f.processors)) {
        expect(fn).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('isolates synchronous processor exceptions', async () => {
    const f = fixture();

    f.processors.bidding.mockImplementationOnce(() => {
      throw new Error('synchronous failure');
    });

    const result = await f.orchestrator.run();

    expect(result.kind).toBe('PROCESSED');
    expect(f.processors.finalReview).toHaveBeenCalledOnce();
  });

  it('rejects overlapping local cycles', async () => {
    const f = fixture();

    let release!: (value: string) => void;

    f.processors.bidding.mockImplementationOnce(
      () => new Promise<string>(resolve => {
        release = resolve;
      }),
    );

    const first = f.orchestrator.run();

    expect(await f.orchestrator.run()).toEqual({
      kind: 'BUSY',
    });

    expect(f.processors.bidding).toHaveBeenCalledTimes(1);
    expect(f.processors.preparation).not.toHaveBeenCalled();

    release('finished');

    await first;

    expect(f.processors.finalReview).toHaveBeenCalledOnce();
  });

  it('releases the guard after processor failures', async () => {
    const f = fixture();

    f.processors.bidding.mockRejectedValueOnce(
      new Error('temporary failure'),
    );

    await f.orchestrator.run();

    const next = await f.orchestrator.run();

    expect(next.kind).toBe('PROCESSED');
    expect(f.processors.bidding).toHaveBeenCalledTimes(2);
  });

  it('waits for each stage before starting the next', async () => {
    const f = fixture();

    let release!: (value: string) => void;

    f.processors.preparation.mockImplementationOnce(
      () => new Promise<string>(resolve => {
        release = resolve;
      }),
    );

    const pending = f.orchestrator.run();

    await Promise.resolve();

    expect(f.processors.preparation).toHaveBeenCalledOnce();
    expect(f.processors.finalReview).not.toHaveBeenCalled();

    release('finished');

    await pending;

    expect(f.processors.finalReview).toHaveBeenCalledOnce();
  });

  it('returns immutable cycle metadata', async () => {
    const f = fixture();

    const result = await f.orchestrator.run();

    expect(Object.isFrozen(result)).toBe(true);

    if (result.kind !== 'PROCESSED') {
      throw new Error('Unexpected busy cycle');
    }

    expect(Object.isFrozen(result.outcomes)).toBe(true);

    for (const outcome of result.outcomes) {
      expect(Object.isFrozen(outcome)).toBe(true);
    }
  });
});
