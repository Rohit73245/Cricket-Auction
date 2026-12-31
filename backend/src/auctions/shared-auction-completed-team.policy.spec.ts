import { describe, expect, it } from 'vitest';

import {
  assertSquadCanAcquirePlayers,
  isSquadCompleted,
  type PersistedSquadCompletion,
} from './shared-auction-completed-team.policy.js';

const completedAt = new Date('2026-12-30T10:00:00Z');

const incomplete = {
  squadCompletedAt: null,
  squadCompletionSource: null,
};

describe('Persisted squad completion protection', () => {
  it('recognizes an incomplete squad', () => {
    expect(isSquadCompleted(incomplete)).toBe(false);
  });

  it('allows an incomplete squad to acquire players', () => {
    expect(() =>
      assertSquadCanAcquirePlayers(incomplete),
    ).not.toThrow();
  });

  it.each(['DECLARE', 'AUTO_MAXIMUM'])(
    'recognizes completed squad from %s',
    squadCompletionSource => {
      expect(isSquadCompleted({
        squadCompletedAt: completedAt,
        squadCompletionSource,
      })).toBe(true);
    },
  );

  it.each(['DECLARE', 'AUTO_MAXIMUM'])(
    'blocks acquisition after %s',
    squadCompletionSource => {
      expect(() => assertSquadCanAcquirePlayers({
        squadCompletedAt: completedAt,
        squadCompletionSource,
      })).toThrow('Completed squad');
    },
  );

  const invalid: Array<
    PersistedSquadCompletion | null | undefined
  > = [
    null,
    undefined,
    {},
    { squadCompletedAt: null },
    { squadCompletionSource: null },
    {
      squadCompletedAt: completedAt,
      squadCompletionSource: null,
    },
    {
      squadCompletedAt: null,
      squadCompletionSource: 'DECLARE',
    },
    {
      squadCompletedAt: new Date(NaN),
      squadCompletionSource: 'DECLARE',
    },
    {
      squadCompletedAt: completedAt,
      squadCompletionSource: 'REOPEN',
    },
    {
      squadCompletedAt: completedAt,
      squadCompletionSource: '',
    },
    {
      squadCompletedAt: completedAt,
      squadCompletionSource: undefined,
    },
    {
      squadCompletedAt: undefined,
      squadCompletionSource: 'AUTO_MAXIMUM',
    },
  ];

  it.each(invalid)(
    'rejects invalid persisted state %j',
    state => {
      expect(() => isSquadCompleted(state)).toThrow();
      expect(() =>
        assertSquadCanAcquirePlayers(state),
      ).toThrow();
    },
  );

  it('does not mutate completion metadata', () => {
    const state = Object.freeze({
      squadCompletedAt: completedAt,
      squadCompletionSource: 'DECLARE',
    });

    expect(isSquadCompleted(state)).toBe(true);
    expect(state.squadCompletedAt).toBe(completedAt);
    expect(state.squadCompletionSource).toBe('DECLARE');
  });
});
