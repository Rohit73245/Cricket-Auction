import { describe, expect, it } from 'vitest';

import {
  importFreshSquadPlayerEntries,
  importFreshSquadPlayerSheet,
  importFreshSquadPlayerCsv,
  importPreviousSquadEntries,
} from './custom-retention-previous-squad-import.js';

import {
  prepareFullyCustomisedFreshSquadDraft,
} from './fully-customised-fresh-squad-draft.js';

describe('Fully Customised Fresh Squad draft', () => {
  const player = {
    name: 'Synthetic Player',
    role: 'Batter',
    basePrice: '100.00',
  };

  function fixture() {
    return {
      auctionId: '11111111-1111-4111-8111-111111111111',
      teams: [
        { teamCode: 'A', teamName: 'Alpha' },
        { teamCode: 'B', teamName: 'Beta' },
      ],
      currency: 'INR',
      teamPurse: '1000.00',
      players: [player],
      minimumSquadSize: 1,
      maximumSquadSize: 4,
      queueMode: 'ALL_PLAYERS',
      bidIncrements: {
        mode: 'FIXED',
        increment: '10.00',
      },
    };
  }

  it('normalizes individual players without previous-squad fields', () => {
    const rows = importFreshSquadPlayerEntries([player]);

    expect(rows[0]).toMatchObject({
      name: 'Synthetic Player',
      role: 'BATTER',
      basePrice: '100.00',
      nationality: null,
      playerId: null,
    });

    expect(rows[0]).not.toHaveProperty('previousTeam');
    expect(rows[0]).not.toHaveProperty('previousPrice');
  });

  it('reuses spreadsheet header and player normalization', () => {
    const rows = importFreshSquadPlayerSheet([
      ['Player Name', 'Role', 'Base Price'],
      ['Sheet Player', 'Wicketkeeper', 200],
    ]);

    expect(rows[0]).toMatchObject({
      name: 'Sheet Player',
      role: 'WICKET_KEEPER',
      basePrice: '200.00',
    });
  });

  it('reuses escaped CSV parsing', () => {
    const rows = importFreshSquadPlayerCsv(
      'Player Name,Role,Base Price\n"Player, Junior",Bowler,50',
    );

    expect(rows[0]).toMatchObject({
      name: 'Player, Junior',
      role: 'BOWLER',
      basePrice: '50.00',
    });
  });

  it('rejects previous-team data in a Fresh Squad upload', () => {
    expect(() => importFreshSquadPlayerEntries([
      { ...player, previousTeam: 'A' },
    ])).toThrow();
  });

  it('rejects previous-price spreadsheet columns', () => {
    expect(() => importFreshSquadPlayerSheet([
      ['Player Name', 'Role', 'Base Price', 'Previous Price'],
      ['Player', 'BATTER', 100, 200],
    ])).toThrow();
  });

  it('preserves required previous-squad validation', () => {
    expect(() => importPreviousSquadEntries([player])).toThrow();

    expect(importPreviousSquadEntries([
      {
        ...player,
        previousTeam: 'A',
        previousPrice: '200.00',
      },
    ])).toHaveLength(1);
  });

  it('rejects ambiguous duplicate players', () => {
    expect(() => importFreshSquadPlayerEntries([
      player, { ...player, name: 'synthetic player' },
    ])).toThrow();
  });

  it('rejects invalid base prices and roles', () => {
    expect(() => importFreshSquadPlayerEntries([
      { ...player, basePrice: '0.00' },
    ])).toThrow();

    expect(() => importFreshSquadPlayerEntries([
      { ...player, role: 'unknown' },
    ])).toThrow();
  });

  it('preserves optional classification and profile fields', () => {
    const rows = importFreshSquadPlayerEntries([
      {
        ...player,
        nationality: 'India',
        age: 25,
        city: 'Pune',
        classification: 'uncapped',
      },
    ]);

    expect(rows[0]).toMatchObject({
      nationality: 'India',
      age: 25,
      city: 'Pune',
      classification: 'UNCAPPED',
    });
  });

  it.each(['INR', 'USD', 'VIRTUAL_POINTS'])(
    'prepares equal team purses using %s',
    currency => {
      const plan = prepareFullyCustomisedFreshSquadDraft({
        ...fixture(), currency,
      });

      expect(plan).toMatchObject({
        format: 'FRESH_SQUAD',
        mode: 'CUSTOM',
        currency,
        maximumOverseasPlayers: null,
        teamPurse: '1000.00',
      });

      expect(plan.teams.map(team => team.teamPurse))
        .toEqual(['1000.00', '1000.00']);
    },
  );

  it('binds deterministic player keys to the auction identity', () => {
    const first = prepareFullyCustomisedFreshSquadDraft(fixture());

    const repeated = prepareFullyCustomisedFreshSquadDraft(fixture());

    const other = prepareFullyCustomisedFreshSquadDraft({
      ...fixture(),
      auctionId: '22222222-2222-4222-8222-222222222222',
    });

    expect(first.players[0]!.draftPlayerKey)
      .toBe(repeated.players[0]!.draftPlayerKey);

    expect(first.players[0]!.draftPlayerKey)
      .not.toBe(other.players[0]!.draftPlayerKey);
  });

  it('supports Set-wise configuration and tiered bid increments', () => {
    const plan = prepareFullyCustomisedFreshSquadDraft({
      ...fixture(),
      queueMode: 'SET_WISE',
      bidIncrements: {
        mode: 'TIERED',
        tiers: [{ below: '500.00', increment: '10.00' }],
        aboveLastTier: { mode: 'FIXED', increment: '20.00' },
      },
    });

    expect(plan.queueMode).toBe('SET_WISE');
    expect(plan.bidIncrements.mode).toBe('TIERED');
  });

  it('rejects an overseas-player limit', () => {
    expect(() => prepareFullyCustomisedFreshSquadDraft({
      ...fixture(), maximumOverseasPlayers: 4,
    })).toThrow();
  });

  it('rejects fewer than two teams', () => {
    const input = fixture();

    expect(() => prepareFullyCustomisedFreshSquadDraft({
      ...input, teams: input.teams.slice(0, 1),
    })).toThrow();
  });

  it('rejects invalid squad-size and queue configuration', () => {
    expect(() => prepareFullyCustomisedFreshSquadDraft({
      ...fixture(), minimumSquadSize: 5,
    })).toThrow();

    expect(() => prepareFullyCustomisedFreshSquadDraft({
      ...fixture(), queueMode: 'UNKNOWN',
    })).toThrow();
  });
});
