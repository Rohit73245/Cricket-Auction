import { describe, expect, it } from 'vitest';

import {
  prepareFullyCustomisedFreshSquadDraft,
} from './fully-customised-fresh-squad-draft.js';

import {
  buildFullyCustomisedFreshSquadInitializationPlan,
} from './fully-customised-fresh-squad-initialization-plan.js';

const auctionId = '00000000-0000-4000-8000-000000000001';
const ownerA = '00000000-0000-4000-8000-000000000002';
const ownerB = '00000000-0000-4000-8000-000000000003';
const ownerC = '00000000-0000-4000-8000-000000000004';

function draft(
  queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
  currency = 'INR',
) {
  return prepareFullyCustomisedFreshSquadDraft({
    auctionId,
    currency,
    teamPurse: '1000.00',
    queueMode,
    minimumSquadSize: 1,
    maximumSquadSize: 4,
    maximumOverseasPlayers: null,
    bidIncrements: {
      mode: 'FIXED',
      increment: '10.00',
    },
    teams: [
      { teamCode: 'A', teamName: 'Alpha' },
      { teamCode: 'B', teamName: 'Bravo' },
      { teamCode: 'C', teamName: 'Charlie' },
    ],
    players: [
      {
        playerId: ownerC,
        name: 'Player One',
        role: 'BATTER',
        basePrice: '20.00',
        nationality: 'India',
      },
      {
        name: 'Player Two',
        role: 'BOWLER',
        basePrice: '30.00',
      },
      {
        name: 'Player Three',
        role: 'ALL_ROUNDER',
        basePrice: '40.00',
      },
    ],
  });
}

const selection = {
  participatingTeams: [
    { teamCode: 'A', ownerUserId: ownerA },
    { teamCode: 'B', ownerUserId: ownerB },
  ],
  removedTeamCodes: ['C'],
};

describe('Fully Customised Fresh Squad initialization', () => {
  it('initializes only participating teams', () => {
    const plan =
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(), selection,
      );

    expect(plan.selectedTeams).toEqual(['A', 'B']);
    expect(plan.removedTeamCodes).toEqual(['C']);
    expect(plan.teams).toHaveLength(2);
  });

  it('preserves all players after ownerless team removal', () => {
    const plan =
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(), selection,
      );

    expect(plan.inventory).toHaveLength(3);
    expect(
      plan.inventory.map(player => player.source.name),
    ).toEqual([
      'Player One',
      'Player Two',
      'Player Three',
    ]);
  });

  it('assigns new scoped Player identities', () => {
    const plan =
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(), selection,
      );

    expect(plan.inventory[0]?.playerId).not.toBe(ownerC);

    expect(
      new Set(plan.inventory.map(player => player.playerId))
        .size,
    ).toBe(3);

    expect(
      plan.inventory[0]?.source.sourcePlayerId,
    ).toBe(ownerC);
  });

  it('preserves deterministic draft identities', () => {
    const prepared = draft();

    const plan =
      buildFullyCustomisedFreshSquadInitializationPlan(
        prepared, selection,
      );

    expect(
      plan.inventory.map(player => player.draftPlayerKey),
    ).toEqual(
      prepared.players.map(player => player.draftPlayerKey),
    );
  });

  it.each(['INR', 'USD', 'VIRTUAL_POINTS'])(
    'initializes equal full purses in %s',
    currency => {
      const plan =
        buildFullyCustomisedFreshSquadInitializationPlan(
          draft('ALL_PLAYERS', currency), selection,
        );

      expect(plan.currency).toBe(currency);

      for (const team of plan.teams) {
        expect(team.totalPurse).toBe('1000.00');
        expect(team.remainingPurse).toBe('1000.00');
        expect(team.retentionDeduction).toBe('0.00');
        expect(team.retentionInitializedAt).toBeNull();
        expect(team.squadCompletedAt).toBeNull();
      }
    },
  );

  it.each(['ALL_PLAYERS', 'SET_WISE'] as const)(
    'preserves %s without inventing finalized set assignments',
    queueMode => {
      const plan =
        buildFullyCustomisedFreshSquadInitializationPlan(
          draft(queueMode), selection,
        );

      expect(plan.queueMode).toBe(queueMode);
      expect(
        plan.inventory.map(player => player.queueOrder),
      ).toEqual([1, 2, 3]);

      for (const player of plan.inventory) {
        expect(player.status).toBe('QUEUED');
        expect(player.allocationType).toBe('AUCTION_POOL');
        expect(player.teamId).toBeNull();
        expect(player.soldPrice).toBeNull();
        expect(player.setNumber).toBeNull();
        expect(player.setCode).toBeNull();
        expect(player.officialSerial).toBeNull();
      }
    },
  );

  it('supports all configured teams participating', () => {
    const plan =
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(),
        {
          participatingTeams: [
            ...selection.participatingTeams,
            { teamCode: 'C', ownerUserId: ownerC },
          ],
          removedTeamCodes: [],
        },
      );

    expect(plan.selectedTeams).toEqual(['A', 'B', 'C']);
  });

  it('rejects unspecified team disposition', () => {
    expect(() =>
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(),
        {
          ...selection,
          removedTeamCodes: [],
        },
      ),
    ).toThrow('incomplete participating team selection');
  });

  it('rejects fewer than two participating teams', () => {
    expect(() =>
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(),
        {
          participatingTeams: [
            { teamCode: 'A', ownerUserId: ownerA },
          ],
          removedTeamCodes: ['B', 'C'],
        },
      ),
    ).toThrow('incomplete participating team selection');
  });

  it('rejects conflicting participation and removal', () => {
    expect(() =>
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(),
        {
          ...selection,
          removedTeamCodes: ['A', 'C'],
        },
      ),
    ).toThrow('invalid participating team');
  });

  it('rejects duplicate participating teams', () => {
    expect(() =>
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(),
        {
          ...selection,
          participatingTeams: [
            ...selection.participatingTeams,
            { teamCode: 'A', ownerUserId: ownerC },
          ],
        },
      ),
    ).toThrow('invalid participating team');
  });

  it('rejects unknown removed teams', () => {
    expect(() =>
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(),
        {
          ...selection,
          removedTeamCodes: ['UNKNOWN'],
        },
      ),
    ).toThrow('unknown or duplicate removed team');
  });

  it('rejects invalid ownership identity', () => {
    expect(() =>
      buildFullyCustomisedFreshSquadInitializationPlan(
        draft(),
        {
          ...selection,
          participatingTeams: [
            { teamCode: 'A', ownerUserId: 'invalid' },
            { teamCode: 'B', ownerUserId: ownerB },
          ],
        },
      ),
    ).toThrow('invalid owner identity');
  });
});
