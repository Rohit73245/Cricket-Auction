import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaClient } from '../../generated/prisma/client.js';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';

import {
  activateAuthorizedFreshSquadAuction,
} from './fresh-squad-activation-prisma.js';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  configuration: vi.fn(),
  bound: vi.fn(),
  initializationPlan: vi.fn(),
}));

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: mocks.authorize,
}));

vi.mock('./fresh-squad-configuration-prisma.js', () => ({
  loadTrustedFreshSquadConfiguration: mocks.configuration,
}));

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundFreshSquadSnapshots: mocks.bound,
}));

vi.mock('./fresh-squad-initialization-plan.js', () => ({
  buildFreshSquadInitializationPlan: mocks.initializationPlan,
}));

describe('Fresh Squad transactional activation', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const host = '22222222-2222-4222-8222-222222222222';
  const session = '33333333-3333-4333-8333-333333333333';
  const rulebook = '44444444-4444-4444-8444-444444444444';
  const dataset = '55555555-5555-4555-8555-555555555555';
  const p1 = '66666666-6666-4666-8666-666666666666';
  const p2 = '77777777-7777-4777-8777-777777777777';

  const purse = '1200000000.00';

  const money = (value: string) => ({
    toFixed: () => value,
  });

  const draft = {
    id,
    hostUserId: host,
    format: 'FRESH_SQUAD',
    mode: 'EXISTING_LEAGUE',
    status: 'DRAFT',
    phase: 'IDLE',
    configurationLockedAt: new Date('2026-12-29T10:00:00Z'),
    queueFinalizedAt: new Date('2026-12-29T11:00:00Z'),
    currentSetNumber: null,
    preparationEndsAt: null,
  };

  const tx = {
    $executeRaw: vi.fn(),
    auction: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    auctionTeam: {
      findMany: vi.fn(),
    },
    auctionPlayer: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    bid: {
      count: vi.fn(),
    },
    auctionRetainedPlayer: {
      count: vi.fn(),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn(),
    },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  let authenticated: AuthenticatedSession;

  function actor() {
    return {
      auctionId: id,
      userId: host,
      sessionId: session,
      permission: 'START',
      emailVerified: true,
      sessionExpiresAt: Date.now() + 60_000,
    };
  }

  function teamRows() {
    return ['MI', 'CSK'].map(teamCode => ({
      auctionId: id,
      teamCode,
      teamName: teamCode,
      totalPurse: money(purse),
      remainingPurse: money(purse),
      retentionDeduction: money('0.00'),
      retentionInitializedAt: null,
    }));
  }

  function configure(
    mode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
  ) {
    mocks.configuration.mockResolvedValue({
      selectedTeamCodes: ['MI', 'CSK'],
      excludedPlayerIds: [],
      queueMode: mode,
    });

    const rows = [p1, p2].map((playerId, index) => ({
      playerId,
      queueOrder: index + 1,
      basePrice: '2000000.00',
      officialSerial: index + 1,
      setNumber: mode === 'SET_WISE' ? 1 : null,
      setCode: mode === 'SET_WISE' ? 'BAT1' : null,
      setAssignmentSource:
        mode === 'SET_WISE' ? 'OFFICIAL' : null,
      status: 'QUEUED',
      teamId: null,
      soldPrice: null,
    }));

    mocks.initializationPlan.mockReturnValue({
      datasetId: dataset,
      queueMode: mode,
      playerCount: rows.length,
      players: rows,
    });

    const persisted = rows.map((row, index) => ({
      ...row,
      id: `auction-player-${index + 1}`,
      auctionId: id,
      basePrice: money(row.basePrice),
      biddingStartedAt: null,
      biddingEndsAt: null,
      completedAt: null,
    }));

    tx.auctionPlayer.findMany.mockResolvedValue(persisted);

    tx.auctionPlayerAllocation.findMany.mockResolvedValue(
      rows.map(row => ({
        auctionId: id,
        playerId: row.playerId,
        allocationType: 'AUCTION_POOL',
      })),
    );

    return persisted;
  }

  const activate = () =>
    activateAuthorizedFreshSquadAuction(
      prisma,
      authenticated,
      id,
    );

  function expectNoWrites() {
    expect(tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
    expect(tx.auction.updateMany).not.toHaveBeenCalled();
  }

  beforeEach(() => {
    vi.resetAllMocks();

    authenticated = {
      identity: {
        userId: host,
        sessionId: session,
        expiresAt: Math.floor(Date.now() / 1000) + 60,
      },
    } as AuthenticatedSession;

    transaction.mockImplementation(
      async callback => callback(tx),
    );

    mocks.authorize.mockResolvedValue(actor());

    mocks.bound.mockResolvedValue({
      dataset: { id: dataset },
      rulebook: { id: rulebook, teamPurse: purse },
      teams: ['MI', 'CSK'].map(teamCode => ({
        datasetId: dataset,
        teamCode,
        teamName: teamCode,
      })),
      players: [],
    });

    tx.auction.findUnique.mockResolvedValue({ ...draft });
    tx.auctionTeam.findMany.mockResolvedValue(teamRows());
    tx.bid.count.mockResolvedValue(0);
    tx.auctionRetainedPlayer.count.mockResolvedValue(0);
    tx.auctionPlayer.updateMany.mockResolvedValue({ count: 1 });
    tx.auction.updateMany.mockResolvedValue({ count: 1 });

    configure();
  });

  it('activates the first finalized All Players entry', async () => {
    const result = await activate();

    expect(result).toMatchObject({
      auctionId: id,
      datasetId: dataset,
      rulebookId: rulebook,
      status: 'ACTIVE',
      phase: 'BIDDING',
      queueMode: 'ALL_PLAYERS',
      livePlayerId: 'auction-player-1',
      currentSetNumber: null,
      preparationEndsAt: null,
    });

    expect(tx.auction.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.auctionPlayer.updateMany).toHaveBeenCalledTimes(1);

    // Ordered transition: parent DRAFT/IDLE -> ACTIVE/IDLE, then player LIVE, then parent BIDDING.
    expect(tx.auction.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.auctionPlayer.updateMany.mock.invocationCallOrder[0]!,
    );
    expect(tx.auctionPlayer.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.auction.updateMany.mock.invocationCallOrder[1]!,
    );
    expect(tx.auction.updateMany.mock.calls[0][0].data).toEqual({
      status: 'ACTIVE',
    });
    expect(tx.auction.updateMany.mock.calls[1][0].data).toEqual({
      phase: 'BIDDING',
      currentSetNumber: null,
      preparationEndsAt: null,
    });

    const write = tx.auctionPlayer.updateMany.mock.calls[0][0];

    expect(write.where).toMatchObject({
      auctionId: id,
      queueOrder: 1,
      status: 'QUEUED',
    });

    expect(write.data.status).toBe('LIVE');

    expect(
      write.data.biddingEndsAt.getTime() -
      write.data.biddingStartedAt.getTime(),
    ).toBe(15_000);

    expect(Object.keys(write.data).sort()).toEqual([
      'biddingEndsAt',
      'biddingStartedAt',
      'status',
    ]);
  });

  it('starts Set-wise preparation without activating a player', async () => {
    configure('SET_WISE');

    const before = Date.now();
    const result = await activate();

    expect(result).toMatchObject({
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      currentSetNumber: 1,
      livePlayerId: null,
      biddingEndsAt: null,
    });

    const deadline = Date.parse(result.preparationEndsAt!);

    expect(deadline).toBeGreaterThanOrEqual(before + 60_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 60_000);

    expect(tx.auctionPlayer.updateMany).not.toHaveBeenCalled();

    expect(tx.auction.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.auction.updateMany.mock.calls[0][0].data).toEqual({
      status: 'ACTIVE',
    });
    expect(tx.auction.updateMany.mock.calls[1][0].data).toMatchObject({
      phase: 'SET_PREPARATION',
      currentSetNumber: 1,
    });
  });

  it('preserves the randomized finalized player order', async () => {
    const rows = configure();

    tx.auctionPlayer.findMany.mockResolvedValue([
      { ...rows[1], queueOrder: 1 },
      { ...rows[0], queueOrder: 2 },
    ]);

    const result = await activate();

    expect(result.livePlayerId).toBe('auction-player-2');
  });

  it('uses Serializable isolation and START authorization', async () => {
    await activate();

    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 15000,
      },
    );

    expect(mocks.authorize).toHaveBeenCalledWith(
      tx,
      authenticated,
      { auctionId: id, permission: 'START' },
    );
  });

  it('rejects denied authorization', async () => {
    mocks.authorize.mockRejectedValue(new Error('Forbidden'));

    await expect(activate()).rejects.toThrow('Forbidden');

    expect(tx.auction.findUnique).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it.each([
    { hostUserId: 'another-host' },
    { format: null },
    { format: 'OFFICIAL_RETENTION' },
    { mode: 'CUSTOM' },
    { status: 'ACTIVE' },
    { phase: 'BIDDING' },
    { configurationLockedAt: null },
    { queueFinalizedAt: null },
    { currentSetNumber: 1 },
    { preparationEndsAt: new Date() },
  ])('rejects incompatible auction state %j', async patch => {
    tx.auction.findUnique.mockResolvedValue({
      ...draft,
      ...patch,
    });

    await expect(activate()).rejects.toThrow();
    expect(mocks.configuration).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('rejects a missing auction', async () => {
    tx.auction.findUnique.mockResolvedValue(null);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects missing configuration', async () => {
    mocks.configuration.mockResolvedValue(null);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('fails closed when bound snapshot verification fails', async () => {
    mocks.bound.mockRejectedValue(new Error('Digest mismatch'));

    await expect(activate()).rejects.toThrow('Digest mismatch');
    expectNoWrites();
  });

  it.each([
    { permission: 'WATCH' },
    { emailVerified: false },
    { userId: 'another-user' },
    { sessionId: 'another-session' },
    { sessionExpiresAt: 0 },
  ])('rejects invalid activation authority %j', async patch => {
    mocks.authorize.mockResolvedValue({
      ...actor(),
      ...patch,
    });

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects an expired access token', async () => {
    authenticated = {
      ...authenticated,
      identity: {
        ...authenticated.identity,
        expiresAt: 0,
      },
    };

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects incomplete team inventory', async () => {
    tx.auctionTeam.findMany.mockResolvedValue([]);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects an incorrect remaining purse', async () => {
    const teams = teamRows();
    teams[0].remainingPurse = money('1.00');

    tx.auctionTeam.findMany.mockResolvedValue(teams);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects existing bids', async () => {
    tx.bid.count.mockResolvedValue(1);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects retained players', async () => {
    tx.auctionRetainedPlayer.count.mockResolvedValue(1);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects an empty finalized queue', async () => {
    tx.auctionPlayer.findMany.mockResolvedValue([]);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it.each([
    { queueOrder: 9 },
    { playerId: 'unknown-player' },
    { status: 'LIVE' },
    { basePrice: money('1.00') },
    { biddingStartedAt: new Date() },
    { completedAt: new Date() },
  ])('rejects invalid finalized inventory %j', async patch => {
    const rows = configure();

    tx.auctionPlayer.findMany.mockResolvedValue([
      { ...rows[0], ...patch },
      rows[1],
    ]);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects duplicate finalized player identities', async () => {
    const rows = configure();

    tx.auctionPlayer.findMany.mockResolvedValue([
      rows[0],
      { ...rows[1], playerId: rows[0].playerId },
    ]);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects missing allocations', async () => {
    tx.auctionPlayerAllocation.findMany.mockResolvedValue([]);

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects session expiry during inventory verification', async () => {
    const activeActor = actor();

    mocks.authorize.mockResolvedValue(activeActor);

    tx.auctionPlayerAllocation.findMany.mockImplementation(
      async () => {
        activeActor.sessionExpiresAt = 0;

        return [p1, p2].map(playerId => ({
          auctionId: id,
          playerId,
          allocationType: 'AUCTION_POOL',
        }));
      },
    );

    await expect(activate()).rejects.toThrow();
    expectNoWrites();
  });

  it('rejects a failed conditional player update', async () => {
    tx.auctionPlayer.updateMany.mockResolvedValue({ count: 0 });

    await expect(activate()).rejects.toThrow(
      'First player activation failed.',
    );

    expect(tx.auction.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.auction.updateMany.mock.calls[0][0].data).toEqual({
      status: 'ACTIVE',
    });
  });

  it('rejects a failed conditional auction update', async () => {
    tx.auction.updateMany.mockResolvedValue({ count: 0 });

    await expect(activate()).rejects.toThrow(
      'Fresh Squad activation state changed.',
    );
  });

  it('does not return success when transaction completion fails', async () => {
    transaction.mockImplementationOnce(async callback => {
      await callback(tx);
      throw new Error('Synthetic commit failure');
    });

    await expect(activate()).rejects.toThrow(
      'Synthetic commit failure',
    );
  });
});
