import { describe, expect, it, vi } from 'vitest';

vi.mock('./fresh-squad-team-initialization.js', () => ({
  buildFreshSquadTeamPlan: vi.fn(),
}));

vi.mock('./fresh-squad-initialization-plan.js', () => ({
  buildFreshSquadInitializationPlan: vi.fn(),
}));

import {
  buildFreshSquadTeamPlan,
} from './fresh-squad-team-initialization.js';

import {
  buildFreshSquadInitializationPlan,
} from './fresh-squad-initialization-plan.js';

import {
  initializeFreshSquadDraft,
  type FreshSquadInitializationStore,
  type FreshSquadInitializationTransaction,
  type LockedInitializationInput,
} from './fresh-squad-initialization-transaction.js';

const auctionId =
  '10000000-0000-4000-8000-000000000001';

const actorId =
  '10000000-0000-4000-8000-000000000002';

const datasetId =
  '10000000-0000-4000-8000-000000000003';

function harness() {
  vi.resetAllMocks();

  const events: string[] = [];

  const teamInput: LockedInitializationInput['teamInput'] = {
    datasetId,
    teamPurse: '1250000000.00',
    datasetTeams: [],
    selectedTeamCodes: ['MI', 'CSK'],
  };

  const playerInput = {
    datasetId,
    queueMode: 'ALL_PLAYERS',
  } as LockedInitializationInput['playerInput'];

  const teams = Object.freeze([
    Object.freeze({ teamCode: 'MI' }),
    Object.freeze({ teamCode: 'CSK' }),
  ]) as unknown as ReturnType<typeof buildFreshSquadTeamPlan>;

  const players = Object.freeze({
    datasetId,
    queueMode: 'ALL_PLAYERS',
    playerCount: 1,
    players: Object.freeze([
      Object.freeze({
        playerId: actorId,
        queueOrder: 1,
        basePrice: '3000000.00',
        officialSerial: 1,
        setNumber: null,
        setCode: null,
        setAssignmentSource: null,
        status: 'QUEUED',
        teamId: null,
        soldPrice: null,
      }),
    ]),
  }) as ReturnType<typeof buildFreshSquadInitializationPlan>;

  vi.mocked(buildFreshSquadTeamPlan)
    .mockImplementation(() => {
      events.push('plan-teams');
      return teams;
    });

  vi.mocked(buildFreshSquadInitializationPlan)
    .mockImplementation(() => {
      events.push('plan-players');
      return players;
    });

  const input: LockedInitializationInput = {
    auctionId,
    status: 'IDLE',
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    existingTeamCount: 0,
    existingPlayerCount: 0,
    existingBidCount: 0,
    teamInput,
    playerInput,
  };

  const tx = {
    lockAuthorizeAndLoad: vi.fn(async () => {
      events.push('lock-authorize-load');
      return input;
    }),

    persistTeams: vi.fn(async () => {
      events.push('persist-teams');
      return 2;
    }),

    persistPlayers: vi.fn(async () => {
      events.push('persist-players');
      return 1;
    }),
  };

  const transaction = vi.fn(
    async (
      operation: (
        tx: FreshSquadInitializationTransaction,
      ) => Promise<unknown>,
    ) => {
      events.push('transaction-enter');

      const result = await operation(tx);

      events.push('transaction-return');
      return result;
    },
  );

  const store = {
    transaction,
  } as FreshSquadInitializationStore;

  const run = () =>
    initializeFreshSquadDraft(store, auctionId, actorId);

  return {
    tx, transaction, events,
    teams, players, input, run,
  };
}

describe('Fresh Squad initialization execution', () => {
  it('returns successful initialization counts', async () => {
    const h = harness();

    expect(await h.run()).toEqual({
      auctionId,
      teamCount: 2,
      playerCount: 1,
    });
  });

  it('uses one transaction invocation', async () => {
    const h = harness();

    await h.run();

    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it('locks and authorizes before planning and writing', async () => {
    const h = harness();

    await h.run();

    expect(h.events).toEqual([
      'transaction-enter',
      'lock-authorize-load',
      'plan-teams',
      'plan-players',
      'persist-teams',
      'persist-players',
      'transaction-return',
    ]);
  });

  it('passes the loaded team and player inputs', async () => {
    const h = harness();

    await h.run();

    expect(buildFreshSquadTeamPlan)
      .toHaveBeenCalledWith(h.input.teamInput);

    expect(buildFreshSquadInitializationPlan)
      .toHaveBeenCalledWith(h.input.playerInput);
  });

  it('persists the exact generated plans', async () => {
    const h = harness();

    await h.run();

    expect(h.tx.persistTeams)
      .toHaveBeenCalledWith(auctionId, h.teams);

    expect(h.tx.persistPlayers)
      .toHaveBeenCalledWith(
        auctionId,
        h.players.players,
      );
  });

  it('performs no writes when team planning fails', async () => {
    const h = harness();

    vi.mocked(buildFreshSquadTeamPlan)
      .mockImplementationOnce(() => {
        throw new Error('Team planning failure');
      });

    await expect(h.run())
      .rejects.toThrow('Team planning failure');

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
    expect(h.tx.persistPlayers).not.toHaveBeenCalled();
  });

  it('performs no writes when player planning fails', async () => {
    const h = harness();

    vi.mocked(buildFreshSquadInitializationPlan)
      .mockImplementationOnce(() => {
        throw new Error('Player planning failure');
      });

    await expect(h.run())
      .rejects.toThrow('Player planning failure');

    expect(h.tx.persistTeams).not.toHaveBeenCalled();
    expect(h.tx.persistPlayers).not.toHaveBeenCalled();
  });

  it('propagates team persistence errors', async () => {
    const h = harness();

    h.tx.persistTeams.mockRejectedValueOnce(
      new Error('Team write failure'),
    );

    await expect(h.run())
      .rejects.toThrow('Team write failure');

    expect(h.tx.persistPlayers).not.toHaveBeenCalled();
  });

  it.each([0, 1, 3, -1, 1.5, NaN])(
    'rejects incorrect team write count %s',
    async count => {
      const h = harness();

      h.tx.persistTeams.mockResolvedValueOnce(count);

      await expect(h.run())
        .rejects.toThrow(/team persistence/i);

      expect(h.tx.persistPlayers)
        .not.toHaveBeenCalled();
    },
  );

  it('propagates player persistence errors', async () => {
    const h = harness();

    h.tx.persistPlayers.mockRejectedValueOnce(
      new Error('Player write failure'),
    );

    await expect(h.run())
      .rejects.toThrow('Player write failure');

    expect(h.events)
      .not.toContain('transaction-return');
  });

  it.each([0, 2, -1, 0.5, NaN])(
    'rejects incorrect player write count %s',
    async count => {
      const h = harness();

      h.tx.persistPlayers.mockResolvedValueOnce(count);

      await expect(h.run())
        .rejects.toThrow(/player persistence/i);

      expect(h.events)
        .not.toContain('transaction-return');
    },
  );

  it('returns an immutable success result', async () => {
    const h = harness();

    expect(Object.isFrozen(await h.run())).toBe(true);
  });
});
