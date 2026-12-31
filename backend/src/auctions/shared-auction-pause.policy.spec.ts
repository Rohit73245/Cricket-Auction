import { describe, expect, it } from 'vitest';

import {
  captureAuctionPauseRemainingMs,
  restoreAuctionPauseDeadline,
} from './shared-auction-pause.policy.js';

describe('Shared emergency pause timer policy', () => {
  const now = new Date('2026-12-30T09:00:00.000Z');

  const deadline = (ms: number): Date =>
    new Date(now.getTime() + ms);

  it.each([
    30_000,
    60_000,
    15_000,
    18_432,
    1,
  ])('captures exactly %i milliseconds', remaining => {
    expect(
      captureAuctionPauseRemainingMs(
        deadline(remaining),
        now,
      ),
    ).toBe(remaining);
  });

  it.each([0, -1, -30_000])(
    'rejects an expired timer: %i',
    remaining => {
      expect(() =>
        captureAuctionPauseRemainingMs(
          deadline(remaining),
          now,
        ),
      ).toThrow('Cannot pause an expired');
    },
  );

  it('rejects an invalid deadline', () => {
    expect(() =>
      captureAuctionPauseRemainingMs(
        new Date(NaN),
        now,
      ),
    ).toThrow('Invalid auction timer timestamp');
  });

  it('rejects an invalid pause timestamp', () => {
    expect(() =>
      captureAuctionPauseRemainingMs(
        deadline(30_000),
        new Date(NaN),
      ),
    ).toThrow('Invalid auction timer timestamp');
  });

  it.each([
    30_000,
    60_000,
    15_000,
    18_432,
    1,
  ])('restores exactly %i milliseconds', remaining => {
    const resumedAt = deadline(3_600_000);

    expect(
      restoreAuctionPauseDeadline(
        remaining,
        resumedAt,
      ).getTime(),
    ).toBe(resumedAt.getTime() + remaining);
  });

  it.each([
    0,
    -1,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects invalid persisted duration %s', remaining => {
    expect(() =>
      restoreAuctionPauseDeadline(remaining, now),
    ).toThrow('Invalid persisted auction pause duration');
  });

  it('rejects an invalid resume timestamp', () => {
    expect(() =>
      restoreAuctionPauseDeadline(
        30_000,
        new Date(NaN),
      ),
    ).toThrow('Invalid auction timer timestamp');
  });

  it('rejects deadline overflow', () => {
    expect(() =>
      restoreAuctionPauseDeadline(
        1,
        new Date(8_640_000_000_000_000),
      ),
    ).toThrow('Invalid restored auction timer deadline');
  });

  it('preserves time across repeated pause and resume', () => {
    const firstRemaining = captureAuctionPauseRemainingMs(
      deadline(30_000),
      deadline(11_568),
    );

    expect(firstRemaining).toBe(18_432);

    const resumedAt = deadline(3_600_000);

    const restored = restoreAuctionPauseDeadline(
      firstRemaining,
      resumedAt,
    );

    const secondPause = new Date(
      resumedAt.getTime() + 2_000,
    );

    const secondRemaining = captureAuctionPauseRemainingMs(
      restored,
      secondPause,
    );

    expect(secondRemaining).toBe(16_432);

    const secondResume = deadline(7_200_000);

    expect(
      restoreAuctionPauseDeadline(
        secondRemaining,
        secondResume,
      ).getTime(),
    ).toBe(secondResume.getTime() + 16_432);
  });

  it('does not mutate input timestamps', () => {
    const end = deadline(30_000);
    const originalEnd = end.getTime();
    const originalNow = now.getTime();

    captureAuctionPauseRemainingMs(end, now);
    restoreAuctionPauseDeadline(30_000, now);

    expect(end.getTime()).toBe(originalEnd);
    expect(now.getTime()).toBe(originalNow);
  });
});
