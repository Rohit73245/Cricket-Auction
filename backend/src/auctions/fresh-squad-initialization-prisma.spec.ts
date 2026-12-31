import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundFreshSquadSnapshots: vi.fn(),
}));

import type { PrismaService } from '../prisma.service.js';

import {
  loadBoundFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

import {
  PrismaFreshSquadInitializationStore,
  type FreshSquadInitializationAuthority,
  type AuthorizedInitializationConfiguration,
} from './fresh-squad-initialization-prisma.js';

import type {
  FreshSquadInitializationTransaction,
  FreshSquadTeamPlan,
} from './fresh-squad-initialization-transaction.js';

import type {
  FreshSquadInitializationPlayerRow,
} from './fresh-squad-initialization-plan.js';

const auctionId =
  '10000000-0000-4000-8000-000000000001';

const actorId =
  '10000000-0000-4000-8000-000000000002';

const datasetId =
  '10000000-0000-4000-8000-000000000003';

const playerId =
  '10000000-0000-4000-8000-000000000004';

const teams: FreshSquadTeamPlan = [
  {
    teamCode: 'MI',
    teamName: 'Mumbai Indians',
    totalPurse: '1250000000.00',
    remainingPurse: '1250000000.00',
    retentionDeduction: '0.00',
  },
  {
    teamCode: 'CSK',
    teamName: 'Chennai Super Kings',
    totalPurse: '1250000000.00',
    remainingPurse: '1250000000.00',
    retentionDeduction: '0.00',
  },
];

const players: readonly FreshSquadInitializationPlayerRow[] = [
  {
    playerId,
    queueOrder: 1,
    basePrice: '3000000.00',
    officialSerial: 1,
    setNumber: null,
    setCode: null,
    setAssignmentSource: null,
    status: 'QUEUED',
    teamId: null,
    soldPrice: null,
  },
];

function harness() {
  const events: string[] = [];

  const config: AuthorizedInitializationConfiguration = {
    selectedTeamCodes: ['MI', 'CSK'],
    excludedPlayerIds: [],
    queueMode: 'ALL_PLAYERS',
  };

  const authority = {
    lockActorBeforeAuction: vi.fn(
      async (
        _tx: unknown,
        _actorId: string,
      ): Promise<void> => {},
    ),
    authorizeAndLoadConfiguration: vi.fn(
      async (): Promise<
        AuthorizedInitializationConfiguration | null
      > => {
        events.push('authorize');
        return config;
      },
    ),
  } satisfies FreshSquadInitializationAuthority;

  const tx = {
    $queryRaw: vi.fn(
      async (sql: TemplateStringsArray) => {
        if (sql.join('').includes('FOR UPDATE')) {
          events.push('lock');
          return [{ id: auctionId }];
        }

        events.push('lock-timeout');
        return [];
      },
    ),

    auction: {
      findUniqueOrThrow: vi.fn(async () => ({
        selectedTeams: ['MI', 'CSK'],
      })),
    },

    auctionTeam: {
      count: vi.fn(async () => 0),
      createMany: vi.fn(async () => {
        events.push('teams');
        return { count: 2 };
      }),
    },

    auctionPlayer: {
      count: vi.fn(async () => 0),
      createMany: vi.fn(async () => {
        events.push('players');
        return { count: 1 };
      }),
    },

    bid: {
      count: vi.fn(async () => 0),
    },

    auctionRetainedPlayer: {
      count: vi.fn(async () => 0),
    },

    auctionPlayerAllocation: {
      count: vi.fn(async () => 0),
    },
  };

  const bound = {
    dataset: { id: datasetId },
    rulebook: { teamPurse: '1250000000.00' },
    teams: teams.map(team => ({
      datasetId,
      teamCode: team.teamCode,
      teamName: team.teamName,
    })),
    players: [{
      datasetId,
      playerId,
      playerName: 'Synthetic Test Player',
      role: 'BATTER',
      classification: 'CAPPED',
      isOverseas: false,
      isIndianUncapped: false,
      historicalTeamCode: null,
      officialRetainedTeamCode: null,
      isOfficialAuctionListed: true,
      isEligibleReleasedPlayer: false,
      basePrice: '3000000.00',
      priceSource: 'OFFICIAL',
      officialSerial: 1,
      officialSetNumber: 1,
      officialSetCode: 'BA1',
      sourceEvidence: {},
    }],
  } as unknown as Awaited<
    ReturnType<typeof loadBoundFreshSquadSnapshots>
  >;

  vi.mocked(loadBoundFreshSquadSnapshots)
    .mockImplementation(async () => {
      events.push('snapshot');
      return bound;
    });

  const transaction = vi.fn(
    async (
      operation: (client: typeof tx) => Promise<unknown>,
      _options?: unknown,
    ) => {
      events.push('transaction-enter');

      const result = await operation(tx);

      events.push('transaction-return');

      return result;
    },
  );

  const client = {
    $transaction: transaction,
  } as unknown as Pick<PrismaService, '$transaction'>;

  const store = new PrismaFreshSquadInitializationStore(
    client,
    authority,
  );

  const run = () => store.transaction(async adapter => {
    const input = await adapter.lockAuthorizeAndLoad(
      auctionId,
      actorId,
    );

    await adapter.persistTeams(auctionId, teams);
    await adapter.persistPlayers(auctionId, players);

    return input;
  });

  return {
    tx,
    authority,
    transaction,
    store,
    config,
    events,
    run,
  };
}

describe('Fresh Squad Prisma initialization adapter', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('completes one transaction in the required order', async () => {
    const h = harness();

    const result = await h.run();

    expect(result.auctionId).toBe(auctionId);

    expect(h.events).toEqual([
      'transaction-enter',
      'lock-timeout',
      'lock',
      'authorize',
      'snapshot',
      'teams',
      'players',
      'transaction-return',
    ]);

    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it('uses Serializable isolation and bounded timeouts', async () => {
    const h = harness();

    await h.run();

    expect(h.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );
  });

  it('passes the transaction and exact identities to authority', async () => {
    const h = harness();

    await h.run();

    expect(
      h.authority.authorizeAndLoadConfiguration,
    ).toHaveBeenCalledWith(
      h.tx,
      auctionId,
      actorId,
    );
  });

  it('uses the bound snapshot purse and dataset identity', async () => {
    const h = harness();

    const result = await h.run();

    expect(result.teamInput.teamPurse)
      .toBe('1250000000.00');

    expect(result.teamInput.datasetId).toBe(datasetId);
    expect(result.playerInput.datasetId).toBe(datasetId);
  });

  it('persists the exact team purse and zero retention deduction', async () => {
    const h = harness();

    await h.run();

    expect(h.tx.auctionTeam.createMany)
      .toHaveBeenCalledWith({
        data: teams.map(team => ({
          auctionId,
          ...team,
        })),
      });
  });

  it('persists queued players without skipping duplicates', async () => {
    const h = harness();

    await h.run();

    expect(h.tx.auctionPlayer.createMany)
      .toHaveBeenCalledWith({
        data: [{
          auctionId,
          playerId,
          queueOrder: 1,
          basePrice: '3000000.00',
          officialSerial: 1,
          setNumber: null,
          setCode: null,
          setAssignmentSource: null,
          status: 'QUEUED',
        }],
      });
  });

  it('rejects missing parent auctions before authorization', async () => {
    const h = harness();

    h.tx.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    await expect(h.run()).rejects.toThrow(
      /auction unavailable/i,
    );

    expect(
      h.authority.authorizeAndLoadConfiguration,
    ).not.toHaveBeenCalled();
  });

  it('rejects authorization denial without writes', async () => {
    const h = harness();

    h.authority.authorizeAndLoadConfiguration
      .mockResolvedValueOnce(null);

    await expect(h.run()).rejects.toThrow(
      /authorization denied/i,
    );

    expect(loadBoundFreshSquadSnapshots)
      .not.toHaveBeenCalled();

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();
  });

  it('rejects snapshot verification failures without writes', async () => {
    const h = harness();

    vi.mocked(loadBoundFreshSquadSnapshots)
      .mockRejectedValueOnce(new Error('Digest mismatch'));

    await expect(h.run()).rejects.toThrow(
      'Digest mismatch',
    );

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();
  });

  it.each([
    'auctionTeam',
    'auctionPlayer',
    'bid',
    'auctionRetainedPlayer',
    'auctionPlayerAllocation',
  ] as const)(
    'rejects existing %s records',
    async model => {
      const h = harness();

      h.tx[model].count.mockResolvedValueOnce(1);

      await expect(h.run()).rejects.toThrow(
        /not empty/i,
      );

      expect(h.tx.auctionTeam.createMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejects team writes before locking', async () => {
    const h = harness();

    await expect(
      h.store.transaction(adapter =>
        adapter.persistTeams(auctionId, teams),
      ),
    ).rejects.toThrow(/lock is absent/i);
  });

  it('rejects player writes before team persistence', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );

        return adapter.persistPlayers(
          auctionId,
          players,
        );
      }),
    ).rejects.toThrow(/player persistence request/i);
  });

  it('rejects repeated parent locking', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );

        return adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );
      }),
    ).rejects.toThrow(/lock request/i);
  });

  it('rejects incomplete team insertion', async () => {
    const h = harness();

    h.tx.auctionTeam.createMany
      .mockResolvedValueOnce({ count: 1 });

    await expect(h.run()).rejects.toThrow(
      /incomplete team persistence/i,
    );

    expect(h.tx.auctionPlayer.createMany)
      .not.toHaveBeenCalled();
  });

  it('rejects incomplete player insertion', async () => {
    const h = harness();

    h.tx.auctionPlayer.createMany
      .mockResolvedValueOnce({ count: 0 });

    await expect(h.run()).rejects.toThrow(
      /incomplete player persistence/i,
    );

    expect(h.events)
      .not.toContain('transaction-return');
  });

  it('propagates database write failures', async () => {
    const h = harness();

    h.tx.auctionPlayer.createMany
      .mockRejectedValueOnce(new Error('Write failure'));

    await expect(h.run()).rejects.toThrow(
      'Write failure',
    );

    expect(h.events)
      .not.toContain('transaction-return');
  });

  it('rejects a transaction without both persistence operations', async () => {
    const h = harness();

    await expect(
      h.store.transaction(adapter =>
        adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        ),
      ),
    ).rejects.toThrow(
      /incomplete initialization transaction/i,
    );
  });

  it('rejects a swallowed persistence failure', async () => {
    const h = harness();

    h.tx.auctionPlayer.createMany
      .mockRejectedValueOnce(new Error('Write failure'));

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );

        await adapter.persistTeams(auctionId, teams);

        try {
          await adapter.persistPlayers(
            auctionId,
            players,
          );
        } catch {
          // Simulate an incorrectly swallowed error.
        }

        return true;
      }),
    ).rejects.toThrow(
      /incomplete initialization transaction/i,
    );
  });

  it('rejects use of an adapter after transaction completion', async () => {
    const h = harness();

    const escaped = await h.store.transaction(
      async adapter => {
        await adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );

        await adapter.persistTeams(auctionId, teams);
        await adapter.persistPlayers(auctionId, players);

        return adapter;
      },
    );

    await expect(
      escaped.persistTeams(auctionId, teams),
    ).rejects.toThrow(/transaction unavailable/i);
  });
});


describe('Fresh Squad fail-closed lock violations', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('invalidates a transaction after a swallowed pre-lock write', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        try {
          await adapter.persistTeams(auctionId, teams);
        } catch {
          // A caller must not recover from a lock violation.
        }

        return adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );
      }),
    ).rejects.toThrow(/transaction unavailable/i);

    expect(h.authority.authorizeAndLoadConfiguration)
      .not.toHaveBeenCalled();

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();
  });

  it('invalidates a transaction after a wrong-auction team write', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );

        try {
          await adapter.persistTeams(actorId, teams);
        } catch {
          // The invalid request must poison the transaction.
        }

        return adapter.persistTeams(auctionId, teams);
      }),
    ).rejects.toThrow(/transaction unavailable/i);

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();
  });

  it('invalidates a transaction after a wrong-auction player write', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );

        await adapter.persistTeams(auctionId, teams);

        try {
          await adapter.persistPlayers(actorId, players);
        } catch {
          // Subsequent valid writes must still be rejected.
        }

        return adapter.persistPlayers(auctionId, players);
      }),
    ).rejects.toThrow(/transaction unavailable/i);

    expect(h.tx.auctionPlayer.createMany)
      .not.toHaveBeenCalled();
  });

  it('rejects commit after a swallowed late lock violation', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );

        await adapter.persistTeams(auctionId, teams);
        await adapter.persistPlayers(auctionId, players);

        try {
          await adapter.persistPlayers(actorId, players);
        } catch {
          // Both successful writes must still be rolled back.
        }

        return true;
      }),
    ).rejects.toThrow(
      /incomplete initialization transaction/i,
    );

    expect(h.events)
      .not.toContain('transaction-return');
  });
});


describe('Trusted initialization persistence plans', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    ['total purse', { totalPurse: '9999999999.00' }],
    ['remaining purse', { remainingPurse: '1.00' }],
    ['team identity', { teamCode: 'UNAUTHORIZED' }],
    ['team name', { teamName: 'Manipulated Team' }],
  ] as const)('rejects manipulated %s', async (_name, change) => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(auctionId, actorId);

        const manipulated = teams.map((team, index) =>
          index === 0 ? { ...team, ...change } : team,
        );

        await adapter.persistTeams(auctionId, manipulated);
      }),
    ).rejects.toThrow();

    expect(h.tx.auctionTeam.createMany).not.toHaveBeenCalled();
    expect(h.tx.auctionPlayer.createMany).not.toHaveBeenCalled();
  });

  it.each([
    ['base price', { basePrice: '1.00' }],
    ['queue order', { queueOrder: 99 }],
    ['official serial', { officialSerial: 99 }],
    ['player identity', {
      playerId: '10000000-0000-4000-8000-000000000099',
    }],
    ['set number', { setNumber: 99 }],
  ] as const)('rejects manipulated player %s', async (_name, change) => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(auctionId, actorId);
        await adapter.persistTeams(auctionId, teams);

        const manipulated = players.map(player => ({
          ...player,
          ...change,
        })) as readonly FreshSquadInitializationPlayerRow[];

        await adapter.persistPlayers(auctionId, manipulated);
      }),
    ).rejects.toThrow();

    expect(h.tx.auctionPlayer.createMany).not.toHaveBeenCalled();
    expect(h.events).not.toContain('transaction-return');
  });

  it('rejects incomplete player inventory', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(auctionId, actorId);
        await adapter.persistTeams(auctionId, teams);
        await adapter.persistPlayers(auctionId, []);
      }),
    ).rejects.toThrow();

    expect(h.tx.auctionPlayer.createMany).not.toHaveBeenCalled();
  });

  it('rejects duplicate player inventory', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(auctionId, actorId);
        await adapter.persistTeams(auctionId, teams);
        await adapter.persistPlayers(auctionId, [
          ...players,
          ...players,
        ]);
      }),
    ).rejects.toThrow();

    expect(h.tx.auctionPlayer.createMany).not.toHaveBeenCalled();
  });

  it('cannot recover from a caught manipulated-plan failure', async () => {
    const h = harness();

    await expect(
      h.store.transaction(async adapter => {
        await adapter.lockAuthorizeAndLoad(auctionId, actorId);

        try {
          await adapter.persistTeams(auctionId, []);
        } catch {
          // Deliberately simulate a caller swallowing the failure.
        }

        await adapter.persistTeams(auctionId, teams);
        await adapter.persistPlayers(auctionId, players);
      }),
    ).rejects.toThrow();

    expect(h.tx.auctionTeam.createMany).not.toHaveBeenCalled();
    expect(h.tx.auctionPlayer.createMany).not.toHaveBeenCalled();
  });
});


describe('Persisted Fresh Squad team selection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('rejects authorized teams that differ from persisted selection', async () => {
    const h = harness();

    h.tx.auction.findUniqueOrThrow.mockResolvedValueOnce({
      selectedTeams: ['MI', 'RCB'],
    });

    await expect(h.run()).rejects.toThrow(
      /do not match persisted auction selection/i,
    );

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();

    expect(h.tx.auctionPlayer.createMany)
      .not.toHaveBeenCalled();
  });

  it('rejects an empty persisted team selection', async () => {
    const h = harness();

    h.tx.auction.findUniqueOrThrow.mockResolvedValueOnce({
      selectedTeams: [],
    });

    await expect(h.run()).rejects.toThrow(
      /do not match persisted auction selection/i,
    );

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();
  });

  it('rejects duplicate persisted team codes', async () => {
    const h = harness();

    h.tx.auction.findUniqueOrThrow.mockResolvedValueOnce({
      selectedTeams: ['MI', 'MI'],
    });

    await expect(h.run()).rejects.toThrow(
      /do not match persisted auction selection/i,
    );

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();
  });

  it('accepts an equivalent selection in a different order', async () => {
    const h = harness();

    h.tx.auction.findUniqueOrThrow.mockResolvedValueOnce({
      selectedTeams: ['CSK', 'MI'],
    });

    await expect(h.run()).resolves.toBeDefined();
  });
});


describe('Pre-auction actor authentication', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('authenticates before acquiring the parent auction lock', async () => {
    const h = harness();

    h.authority.lockActorBeforeAuction.mockImplementation(
      async () => {
        h.events.push('authenticate');
      },
    );

    await h.run();

    expect(h.events.indexOf('authenticate'))
      .toBeGreaterThan(-1);

    expect(h.events.indexOf('authenticate'))
      .toBeLessThan(h.events.indexOf('lock'));

    expect(h.events.indexOf('lock'))
      .toBeLessThan(h.events.indexOf('authorize'));
  });

  it('passes the same transaction and exact actor identity', async () => {
    const h = harness();

    await h.run();

    expect(h.authority.lockActorBeforeAuction)
      .toHaveBeenCalledExactlyOnceWith(h.tx, actorId);
  });

  it('rejects authentication failure before auction locking', async () => {
    const h = harness();

    h.authority.lockActorBeforeAuction.mockRejectedValueOnce(
      new Error('Authentication denied'),
    );

    await expect(h.run()).rejects.toThrow();

    expect(h.events).not.toContain('lock');

    expect(h.authority.authorizeAndLoadConfiguration)
      .not.toHaveBeenCalled();

    expect(loadBoundFreshSquadSnapshots)
      .not.toHaveBeenCalled();

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();

    expect(h.tx.auctionPlayer.createMany)
      .not.toHaveBeenCalled();
  });

  it('cannot recover from a swallowed authentication failure', async () => {
    const h = harness();

    h.authority.lockActorBeforeAuction.mockRejectedValueOnce(
      new Error('Authentication denied'),
    );

    await expect(
      h.store.transaction(async adapter => {
        try {
          await adapter.lockAuthorizeAndLoad(
            auctionId,
            actorId,
          );
        } catch {
          // Deliberately swallow the authentication error.
        }

        await adapter.lockAuthorizeAndLoad(
          auctionId,
          actorId,
        );

        return true;
      }),
    ).rejects.toThrow();

    expect(h.authority.lockActorBeforeAuction)
      .toHaveBeenCalledTimes(1);

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();

    expect(h.tx.auctionPlayer.createMany)
      .not.toHaveBeenCalled();
  });

  it('does not persist records when ownership is denied after authentication', async () => {
    const h = harness();

    h.authority.authorizeAndLoadConfiguration
      .mockResolvedValueOnce(null);

    await expect(h.run()).rejects.toThrow();

    expect(h.authority.lockActorBeforeAuction)
      .toHaveBeenCalledTimes(1);

    expect(loadBoundFreshSquadSnapshots)
      .not.toHaveBeenCalled();

    expect(h.tx.auctionTeam.createMany)
      .not.toHaveBeenCalled();

    expect(h.tx.auctionPlayer.createMany)
      .not.toHaveBeenCalled();
  });
});
