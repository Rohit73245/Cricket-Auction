import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserSessionInspectionQueue } from './browser-session-inspection-queue';
import type { AutomaticSessionInspectionResult } from '../services/automatic-session-inspection.service';

describe('scheduled session inspection probes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts revision zero, coalesces and enforces the 15-second probe budget', async () => {
    const inspect = vi.fn(async (): Promise<AutomaticSessionInspectionResult> => 'PRESERVED');
    const q = new BrowserSessionInspectionQueue(inspect);
    q.probe(0n);
    q.probe(0n);
    await vi.advanceTimersByTimeAsync(200);
    expect(inspect).toHaveBeenCalledExactlyOnceWith(0n, true);
    q.probe(0n);
    await vi.advanceTimersByTimeAsync(14800);
    expect(inspect).toHaveBeenCalledTimes(1);
    q.probe(0n);
    await vi.advanceTimersByTimeAsync(200);
    expect(inspect).toHaveBeenCalledTimes(2);
    q.dispose();
  });

  it('backs off for a minute after an unconfirmed network outcome', async () => {
    const inspect = vi.fn(async (): Promise<AutomaticSessionInspectionResult> => 'UNCONFIRMED');
    const q = new BrowserSessionInspectionQueue(inspect);
    q.probe(0n);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(15000);
    q.probe(0n);
    await vi.advanceTimersByTimeAsync(45000);
    expect(inspect).toHaveBeenCalledTimes(1);
    q.probe(0n);
    await vi.advanceTimersByTimeAsync(200);
    expect(inspect).toHaveBeenCalledTimes(2);
    q.dispose();
  });

  it('does not overlap a scheduled probe with a notification', async () => {
    let complete!: (value: AutomaticSessionInspectionResult) => void;
    const inspect = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<AutomaticSessionInspectionResult>((resolve) => {
            complete = resolve;
          }),
      )
      .mockResolvedValue('PRESERVED');
    const q = new BrowserSessionInspectionQueue(inspect);
    q.probe(0n);
    await vi.advanceTimersByTimeAsync(200);
    q.notify(1n);
    q.probe(1n);
    await vi.advanceTimersByTimeAsync(2000);
    expect(inspect).toHaveBeenCalledTimes(1);
    complete('PRESERVED');
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(200);
    expect(inspect).toHaveBeenNthCalledWith(2, 1n);
    q.dispose();
  });

  it('disposal cancels a pending scheduled probe', async () => {
    const inspect = vi.fn(async (): Promise<AutomaticSessionInspectionResult> => 'PRESERVED');
    const q = new BrowserSessionInspectionQueue(inspect);
    q.probe(0n);
    q.dispose();
    await vi.advanceTimersByTimeAsync(60000);
    expect(inspect).not.toHaveBeenCalled();
  });
});
