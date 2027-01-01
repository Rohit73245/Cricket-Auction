import { describe, expect, it } from 'vitest';

import {
  prepareFullyCustomisedRetentionDraft,
  type FullyCustomisedRetentionDraftInput,
} from './fully-customised-retention-draft.js';

import {
  importPreviousSquadCsv,
} from './custom-retention-previous-squad-import.js';

const AUCTION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const teams = [
  { teamCode: 'A', teamName: 'Team A' },
  { teamCode: 'B', teamName: 'Team B' },
];

const players = [
  {
    playerId: 'P1',
    name: 'Synthetic Player A',
    role: 'BATTER',
    previousTeam: 'Team A',
    previousPrice: '1000.00',
    basePrice: '73.25',
  },
  {
    name: 'Synthetic Player B',
    role: 'BOWLER',
    previousTeam: 'B',
    previousPrice: '900.00',
    basePrice: '35.00',
  },
];

function draft(
  overrides: Partial<FullyCustomisedRetentionDraftInput> = {},
) {
  return prepareFullyCustomisedRetentionDraft({
    auctionId: AUCTION,
    teams,
    previousPlayers: players,
    currency: 'INR',
    teamPurse: '100000.00',
    ...overrides,
  });
}

describe('Fully Customised Retention draft preparation', () => {
  it('prepares the requested mode and format without persistence', () => {
    const result = draft();

    expect(result).toMatchObject({
      auctionId: AUCTION,
      mode: 'CUSTOM',
      format: 'CUSTOM_RETENTION',
      currency: 'INR',
    });

    expect(result.teams).toHaveLength(2);
    expect(result.previousPlayers).toHaveLength(2);
  });

  it('maps previous team names and short codes', () => {
    const result = draft();

    expect(result.previousPlayers[0].previousTeamCode).toBe('A');
    expect(result.previousPlayers[1].previousTeamCode).toBe('B');
    expect(result.teams[0].previousPlayers).toHaveLength(1);
  });

  it('supports normalized previous team aliases', () => {
    const result = draft({
      previousPlayers: [
        { ...players[0], previousTeam: '  TEAM   A ' },
      ],
    });

    expect(result.previousPlayers[0].previousTeamCode).toBe('A');
  });

  it('preserves host prices without applying official fallback prices', () => {
    expect(draft().previousPlayers[0]).toMatchObject({
      basePrice: '73.25',
      previousPrice: '1000.00',
    });
  });

  it('gives every team the same configured starting purse', () => {
    const result = draft();

    expect(result.teams.map(team => team.teamPurse))
      .toEqual(['100000.00', '100000.00']);
  });

  it('connects already normalized CSV import rows', () => {
    const imported = importPreviousSquadCsv(
      'Player Name,Role,Base Price,Previous Team,Previous Price\n' +
      'Player C,BOWLER,50,Team A,100',
    );

    const result = draft({ previousPlayers: imported });

    expect(result.previousPlayers[0].basePrice).toBe('50.00');
    expect(result.previousPlayers[0].previousTeamCode).toBe('A');
  });

  it('allows teams without historical players', () => {
    const result = draft({
      previousPlayers: [players[0]],
    });

    expect(result.teams[1].previousPlayers).toHaveLength(0);
  });

  it('retains upload identifiers separately from draft identity', () => {
    const player = draft().previousPlayers[0];

    expect(player.sourcePlayerId).toBe('P1');
    expect(player.draftPlayerKey).toMatch(/^[a-f0-9]{64}$/);
    expect(player).not.toHaveProperty('playerId');
  });

  it('gives unidentified players stable draft-scoped identities', () => {
    expect(draft().previousPlayers[1].draftPlayerKey)
      .toBe(draft().previousPlayers[1].draftPlayerKey);
  });

  it('preserves draft identity when import row ordering changes', () => {
    const first = draft();

    const reordered = draft({
      previousPlayers: [...players].reverse(),
    });

    expect(first.previousPlayers[0].draftPlayerKey)
      .toBe(reordered.previousPlayers[1].draftPlayerKey);
  });

  it('does not reuse draft keys across different auctions', () => {
    const first = draft();

    const second = draft({
      auctionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });

    expect(first.previousPlayers[0].draftPlayerKey)
      .not.toBe(second.previousPlayers[0].draftPlayerKey);
  });

  it('requires a valid auction draft identifier', () => {
    expect(() => draft({ auctionId: 'invalid' })).toThrow();
  });

  it('requires at least two configured teams', () => {
    expect(() => draft({ teams: [teams[0]] }))
      .toThrow(/At least two/);
  });

  it('rejects duplicate team codes case-insensitively', () => {
    expect(() => draft({
      teams: [
        teams[0],
        { teamCode: 'a', teamName: 'Other Team' },
      ],
    })).toThrow(/Duplicate custom team code/);
  });

  it('rejects duplicate team names', () => {
    expect(() => draft({
      teams: [
        teams[0],
        { teamCode: 'C', teamName: 'team a' },
      ],
    })).toThrow(/Duplicate custom team name/);
  });

  it('rejects ambiguous cross-team aliases', () => {
    expect(() => draft({
      teams: [
        { teamCode: 'A', teamName: 'B' },
        { teamCode: 'B', teamName: 'Team B' },
      ],
    })).toThrow(/Ambiguous/);
  });

  it('rejects unknown previous squad teams instead of remapping', () => {
    expect(() => draft({
      previousPlayers: [
        { ...players[0], previousTeam: 'Unknown Team' },
      ],
    })).toThrow(/Unknown previous team/);
  });

  it('rejects duplicate player identities from imported data', () => {
    expect(() => draft({
      previousPlayers: [
        players[0],
        { ...players[0], name: 'Another Player' },
      ],
    })).toThrow(/duplicate player ID/);
  });

  it('preserves an optional team logo URL', () => {
    const result = draft({
      teams: [
        {
          ...teams[0],
          logoUrl: 'https://example.com/logo.png',
        },
        teams[1],
      ],
    });

    expect(result.teams[0].logoUrl)
      .toBe('https://example.com/logo.png');
  });

  it('rejects unsafe logo URL schemes', () => {
    expect(() => draft({
      teams: [
        { ...teams[0], logoUrl: 'file:///private/logo.png' },
        teams[1],
      ],
    })).toThrow(/logo URL/);
  });

  it.each(['INR', 'USD', 'VIRTUAL_POINTS'] as const)(
    'supports approved currency %s',
    value => {
      expect(draft({ currency: value }).currency).toBe(value);
    },
  );

  it('normalizes the virtual-points input alias', () => {
    expect(draft({ currency: 'points' }).currency)
      .toBe('VIRTUAL_POINTS');
  });

  it('rejects unsupported currencies', () => {
    expect(() => draft({ currency: 'UNKNOWN' })).toThrow();
  });

  it.each(['0.00', '-1.00', '100.001', '1e8'])(
    'rejects invalid starting purse %s',
    value => {
      expect(() => draft({ teamPurse: value })).toThrow();
    },
  );

  it('does not mutate input players or teams', () => {
    const original = JSON.stringify({ players, teams });
    const result = draft();

    expect(JSON.stringify({ players, teams })).toBe(original);
    expect(Object.isFrozen(result.previousPlayers)).toBe(true);
  });
});
