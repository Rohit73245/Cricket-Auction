import { describe, expect, it } from 'vitest';
import {
  buildFreshSquadActivationTransition as transition,
} from './fresh-squad-activation-transition.js';

describe('Fresh Squad activation transition', () => {
  const now = new Date('2026-12-30T04:00:00.000Z');

  it('starts All Players mode in BIDDING', () => {
    const result = transition('ALL_PLAYERS', null, now);
    expect(result.phase).toBe('BIDDING');
    expect(result.setWise).toBe(false);
    expect(result.currentSetNumber).toBeNull();
    expect(result.preparationEndsAt).toBeNull();
    expect(result.biddingEndsAt?.getTime())
      .toBe(now.getTime() + 15_000);
  });

  it('does not use official set metadata in All Players mode', () => {
    const result = transition('ALL_PLAYERS', 4, now);
    expect(result.currentSetNumber).toBeNull();
    expect(result.phase).toBe('BIDDING');
  });

  it('starts Set-wise mode in SET_PREPARATION', () => {
    const result = transition('SET_WISE', 1, now);
    expect(result.phase).toBe('SET_PREPARATION');
    expect(result.setWise).toBe(true);
    expect(result.currentSetNumber).toBe(1);
    expect(result.biddingEndsAt).toBeNull();
    expect(result.preparationEndsAt?.getTime())
      .toBe(now.getTime() + 60_000);
  });

  it('preserves the actual first set number', () => {
    expect(transition('SET_WISE', 7, now).currentSetNumber)
      .toBe(7);
  });

  it.each([null, 0, -1, 1.5, NaN, Infinity])(
    'rejects invalid first set %s',
    value => {
      expect(() => transition('SET_WISE', value, now))
        .toThrow('Invalid first auction set.');
    },
  );

  it.each([null, undefined, '', 'UNKNOWN', 'CUSTOM_RETENTION'])(
    'rejects unsupported queue mode %s',
    mode => {
      expect(() => transition(mode, null, now))
        .toThrow('Unsupported activation queue mode.');
    },
  );

  it('rejects an invalid timestamp', () => {
    expect(() =>
      transition('ALL_PLAYERS', null, new Date(NaN)),
    ).toThrow('Invalid activation timestamp.');
  });

  it('does not mutate the supplied timestamp', () => {
    const original = now.getTime();
    const result = transition('ALL_PLAYERS', null, now);

    expect(now.getTime()).toBe(original);
    expect(result.now).not.toBe(now);
  });

  it('handles bidding deadlines across midnight in UTC', () => {
    const result = transition(
      'ALL_PLAYERS',
      null,
      new Date('2026-12-30T23:59:50.000Z'),
    );

    expect(result.biddingEndsAt?.toISOString())
      .toBe('2026-12-31T00:00:05.000Z');
  });
});
