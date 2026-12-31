import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  parseFreshSquadConfiguration,
} from './fresh-squad-configuration.policy.js';

const playerId =
  '12345678-1234-4234-8234-123456789abc';

function fixture() {
  return {
    selectedTeamCodes: ['TEST', 'TEST2'],
    excludedPlayerIds: [playerId],
    queueMode: 'ALL_PLAYERS',
  };
}

describe('Fresh Squad persistent configuration policy', () => {
  it.each(['ALL_PLAYERS', 'SET_WISE'])(
    'accepts %s mode',
    queueMode => {
      const input = { ...fixture(), queueMode };

      expect(parseFreshSquadConfiguration(input))
        .toEqual(input);
    },
  );

  it('accepts empty exclusions', () => {
    expect(parseFreshSquadConfiguration({
      ...fixture(),
      excludedPlayerIds: [],
    }).excludedPlayerIds).toEqual([]);
  });

  it('returns immutable independent configuration', () => {
    const input = fixture();
    const result = parseFreshSquadConfiguration(input);

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.selectedTeamCodes))
      .toBe(true);
    expect(Object.isFrozen(result.excludedPlayerIds))
      .toBe(true);

    input.selectedTeamCodes.push('TEST3');
    input.excludedPlayerIds.length = 0;

    expect(result.selectedTeamCodes)
      .toEqual(['TEST', 'TEST2']);

    expect(result.excludedPlayerIds)
      .toEqual([playerId]);
  });

  it.each([
    null,
    undefined,
    [],
    '',
    1,
    {},
  ])('rejects invalid root: %j', input => {
    expect(() => parseFreshSquadConfiguration(input))
      .toThrow();
  });

  it.each([
    [],
    ['TEST'],
    ['TEST', 'TEST'],
    ['TEST', ''],
    ['TEST', ' TEST2'],
    ['TEST', 123],
    null,
    'TEST',
  ])('rejects invalid team selection: %j', teams => {
    expect(() => parseFreshSquadConfiguration({
      ...fixture(),
      selectedTeamCodes: teams,
    })).toThrow();
  });

  it.each([
    null,
    {},
    playerId,
    ['invalid'],
    [playerId, playerId],
    [playerId.toUpperCase()],
    ['00000000-0000-0000-0000-000000000000'],
    [123],
  ])('rejects invalid exclusions: %j', exclusions => {
    expect(() => parseFreshSquadConfiguration({
      ...fixture(),
      excludedPlayerIds: exclusions,
    })).toThrow();
  });

  it.each([
    null,
    '',
    'all_players',
    'SET-WISE',
    'RANDOM',
  ])('rejects invalid queue mode: %j', queueMode => {
    expect(() => parseFreshSquadConfiguration({
      ...fixture(),
      queueMode,
    })).toThrow();
  });

  it.each([
    { hostUserId: playerId },
    { datasetId: playerId },
    { configurationLockedAt: null },
    { status: 'ACTIVE' },
    { selectedTeams: ['TEST', 'TEST2'] },
    { rulebookId: playerId },
  ])('rejects injected properties: %j', extra => {
    expect(() => parseFreshSquadConfiguration({
      ...fixture(),
      ...extra,
    })).toThrow();
  });

  it.each([
    'selectedTeamCodes',
    'excludedPlayerIds',
    'queueMode',
  ])('rejects missing %s', key => {
    const input: Record<string, unknown> = fixture();

    delete input[key];

    expect(() => parseFreshSquadConfiguration(input))
      .toThrow();
  });
});
