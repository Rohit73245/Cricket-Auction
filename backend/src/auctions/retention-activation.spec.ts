import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  loadSnapshots: vi.fn(),
  parseConfiguration: vi.fn(),
  buildPlan: vi.fn(),
  resolveCustomRules: vi.fn(),
  customBound: vi.fn(),
  inspectActivationReadiness: vi.fn(),
}));

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: mocks.authorize,
}));

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundOfficialRetentionSnapshots: mocks.loadSnapshots,
  loadBoundCustomRetentionSnapshots: mocks.customBound,
}));

vi.mock('./fresh-squad-configuration.policy.js', () => ({
  parseFreshSquadConfiguration: mocks.parseConfiguration,
}));

vi.mock('./official-retention-initialization-plan.js', () => ({
  buildOfficialRetentionDraftPlan: mocks.buildPlan,
}));

vi.mock('./fully-customised-live-rules.js', () => ({
  resolveFullyCustomisedLiveRules: mocks.resolveCustomRules,
}));

vi.mock('./custom-retention-runtime-integration.js', () => ({
  inspectRetentionQueueFinalizationReadiness: vi.fn(),
  inspectRetentionQueueActivationReadiness: mocks.inspectActivationReadiness,
}));

import {
  activateAuthorizedOfficialRetentionAuction,
  activateAuthorizedCustomRetentionAuction,
} from './retention-queue-finalization.service.js';

const auctionId = '11111111-1111-4111-8111-111111111111';

function fixture(
  queueMode: 'ALL_PLAYERS' | 'SET_WISE' = 'ALL_PLAYERS',
  format: 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION' = 'OFFICIAL_RETENTION',
  mode: 'EXISTING_LEAGUE' | 'CUSTOM' = 'EXISTING_LEAGUE',
) {
  vi.clearAllMocks();

  const now = Date.now();
  const lockedAt = new Date(now - 2000);
  const finalizedAt = new Date(now - 1000);

  const actor = {
    auctionId,
    permission: 'START',
    emailVerified: true,
    userId: 'host',
    sessionId: 'session',
    sessionExpiresAt: now + 60000,
  };

  const authenticated = {
    identity: {
      userId: actor.userId,
      sessionId: actor.sessionId,
      expiresAt: Math.floor(now / 1000) + 60,
    },
  };

  const auction = {
    id: auctionId,
    hostUserId: actor.userId,
    format,
    mode,
    status: 'DRAFT',
    phase: 'IDLE',
    configurationLockedAt: lockedAt,
    queueFinalizedAt: finalizedAt as Date | null,
    queueMode,
    selectedTeams: ['A', 'B'],
    excludedPlayerIds: [],
    rulebookId: 'rulebook',
    datasetId: 'dataset',
    currentSetNumber: null,
    preparationEndsAt: null,
    emergencyPausedAt: null,
    emergencyPauseRemainingMs: null,
    emergencyPausePhase: null,
    emergencyPausePlayerId: null,
    finalReviewStartedAt: null,
    finalReviewEndsAt: null,
  };

  const decimal = (value: string) => ({
    toFixed: () => value,
  });

  const expectedTeams = [
    {
      teamCode: 'A',
      totalPurse: '100.00',
      remainingPurse: '80.00',
      retentionDeduction: '20.00',
    },
    {
      teamCode: 'B',
      totalPurse: '100.00',
      remainingPurse: '100.00',
      retentionDeduction: '0.00',
    },
  ];

  const teams = expectedTeams.map(team => ({
    id: `team-${team.teamCode}`,
    teamCode: team.teamCode,
    ownerUserId: `owner-${team.teamCode}` as string | null,
    totalPurse: decimal(team.totalPurse),
    remainingPurse: decimal(team.remainingPurse),
    retentionDeduction: decimal(team.retentionDeduction),
    retentionPurseAdjustment: decimal('0.00'),
    retentionInitializedAt: lockedAt,
    squadCompletedAt: null,
  }));

  const expectedRetained = {
    playerId: 'retained-player',
    teamCode: 'A',
    salary: '20.00',
    retentionDeduction: '20.00',
  };

  const retained = [{
    playerId: expectedRetained.playerId,
    teamId: 'team-A',
    salary: decimal('20.00'),
    purseDeduction: decimal('20.00'),
    retentionSlot: null,
  }];

  const expectedPlayer = {
    playerId: 'pool-player',
    basePrice: '10.00',
    queueOrder: 1,
    officialSerial: 1,
    setNumber: queueMode === 'SET_WISE' ? 4 : null,
    setCode: queueMode === 'SET_WISE' ? 'BA1' : null,
    setAssignmentSource: null,
  };

  const player = {
    ...expectedPlayer,
    id: 'auction-player',
    auctionId,
    basePrice: decimal('10.00'),
    status: 'QUEUED',
    teamId: null,
    soldPrice: null,
    biddingStartedAt: null,
    biddingEndsAt: null,
    completedAt: null,
  };

  mocks.authorize.mockResolvedValue(actor);

  mocks.resolveCustomRules.mockResolvedValue({});
  mocks.customBound.mockResolvedValue({});

  mocks.inspectActivationReadiness.mockResolvedValue({
    auctionId,
    format,
    mode,
    queueMode,
    participatingTeamCount: 2,
    queuedPlayerCount: 1,
    setCount: queueMode === 'SET_WISE' ? 1 : 0,
    readyToActivate: true,
  });

  mocks.loadSnapshots.mockResolvedValue({
    auction: { id: auctionId },
    rulebook: {
      id: 'rulebook',
      teamPurse: '100.00',
      maximumSquadSize: 25,
    },
    dataset: { id: 'dataset' },
    teams: [],
    players: [],
  });

  mocks.parseConfiguration.mockReturnValue({
    selectedTeamCodes: ['A', 'B'],
    excludedPlayerIds: [],
    queueMode,
  });

  mocks.buildPlan.mockReturnValue({
    retention: {
      teams: expectedTeams,
      retainedPlayers: [expectedRetained],
    },
    queue: {
      players: [expectedPlayer],
    },
  });

  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([
      { nowMs: BigInt(now) },
    ]),
    auction: {
      findUnique: vi.fn().mockResolvedValue(auction),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue(teams),
    },
    auctionRetainedPlayer: {
      findMany: vi.fn().mockResolvedValue(retained),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue([player]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn().mockResolvedValue([
        {
          auctionId,
          playerId: 'retained-player',
          allocationType: 'RETAINED',
        },
        {
          auctionId,
          playerId: 'pool-player',
          allocationType: 'AUCTION_POOL',
        },
      ]),
    },
    bid: {
      count: vi.fn().mockResolvedValue(0),
    },
  };

  const transaction = vi.fn(
    async (operation: (client: typeof tx) => Promise<unknown>) =>
      operation(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Parameters<
    typeof activateAuthorizedOfficialRetentionAuction
  >[0];

  return {
    tx,
    actor,
    auction,
    player,
    transaction,
    now,
    teams,
    execute: () => {
      const trusted = authenticated as unknown as Parameters<
        typeof activateAuthorizedOfficialRetentionAuction
      >[1];

      return format === 'OFFICIAL_RETENTION'
        ? activateAuthorizedOfficialRetentionAuction(
            prisma, trusted, auctionId,
          )
        : activateAuthorizedCustomRetentionAuction(
            prisma, trusted, auctionId, mode,
          );
    },
  };
}

describe('Internal Official Retention activation', () => {
  it('activates ALL_PLAYERS in guarded transactional order', async () => {
    const f = fixture();

    const result = await f.execute();

    expect(result).toMatchObject({
      auctionId,
      status: 'ACTIVE',
      phase: 'BIDDING',
      livePlayerId: 'auction-player',
      currentSetNumber: null,
    });

    expect(f.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: 'Serializable',
      }),
    );

    expect(f.tx.auction.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'DRAFT',
          phase: 'IDLE',
        }),
        data: { status: 'ACTIVE' },
      }),
    );

    expect(f.tx.auctionPlayer.updateMany).toHaveBeenCalledOnce();

    expect(
      f.tx.auction.updateMany.mock.invocationCallOrder[0]!,
    ).toBeLessThan(
      f.tx.auctionPlayer.updateMany.mock.invocationCallOrder[0]!,
    );

    expect(
      f.tx.auctionPlayer.updateMany.mock.invocationCallOrder[0]!,
    ).toBeLessThan(
      f.tx.auction.updateMany.mock.invocationCallOrder[1]!,
    );
  });

  it('enters SET_PREPARATION without prematurely activating a player', async () => {
    const f = fixture('SET_WISE');

    const result = await f.execute();

    expect(result).toMatchObject({
      status: 'ACTIVE',
      phase: 'SET_PREPARATION',
      currentSetNumber: 4,
      livePlayerId: null,
      preparationEndsAt: new Date(f.now + 60000).toISOString(),
    });

    expect(f.tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it('rejects an unfinalized queue without activation writes', async () => {
    const f = fixture();

    f.auction.queueFinalizedAt = null;

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a non-host without activation writes', async () => {
    const f = fixture();

    f.auction.hostUserId = 'another-host';

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects expired activation authority', async () => {
    const f = fixture();

    f.actor.sessionExpiresAt = f.now - 1;

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a corrupted finalized player queue', async () => {
    const f = fixture();

    f.player.queueOrder = 2;

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('stops when the initial activation write conflicts', async () => {
    const f = fixture();

    f.tx.auction.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it('fails rather than returning success if the phase write conflicts', async () => {
    const f = fixture();

    f.tx.auction.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(f.execute()).rejects.toThrow();
  });
});


describe('Internal Custom Retention activation', () => {
  it.each([
    ['EXISTING_LEAGUE', 'ALL_PLAYERS'],
    ['EXISTING_LEAGUE', 'SET_WISE'],
    ['CUSTOM', 'ALL_PLAYERS'],
    ['CUSTOM', 'SET_WISE'],
  ] as const)('activates %s / %s using the shared transition',
    async (mode, queueMode) => {
      const f = fixture(queueMode, 'CUSTOM_RETENTION', mode);

      const result = await f.execute();

      expect(result).toMatchObject({
        format: 'CUSTOM_RETENTION',
        mode,
        status: 'ACTIVE',
        phase: queueMode === 'SET_WISE'
          ? 'SET_PREPARATION'
          : 'BIDDING',
      });

      expect(mocks.inspectActivationReadiness).toHaveBeenCalledOnce();

      expect(mocks.resolveCustomRules).toHaveBeenCalledTimes(
        mode === 'CUSTOM' ? 1 : 0,
      );

      expect(mocks.customBound).toHaveBeenCalledTimes(
        mode === 'EXISTING_LEAGUE' ? 1 : 0,
      );

      expect(f.tx.auctionPlayer.updateMany).toHaveBeenCalledTimes(
        queueMode === 'SET_WISE' ? 0 : 1,
      );
    },
  );

  it('rejects missing accepted ownership', async () => {
    const f = fixture('ALL_PLAYERS', 'CUSTOM_RETENTION', 'CUSTOM');

    f.teams[0]!.ownerUserId = null;

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a mismatched team inventory', async () => {
    const f = fixture('ALL_PLAYERS', 'CUSTOM_RETENTION', 'EXISTING_LEAGUE');

    f.auction.selectedTeams = ['X', 'Y'];

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects unavailable fully customised live rules', async () => {
    const f = fixture('ALL_PLAYERS', 'CUSTOM_RETENTION', 'CUSTOM');

    mocks.resolveCustomRules.mockRejectedValueOnce(
      new Error('Authoritative live rules unavailable'),
    );

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });

  it('rejects an invalid Existing League bound snapshot', async () => {
    const f = fixture(
      'ALL_PLAYERS', 'CUSTOM_RETENTION', 'EXISTING_LEAGUE',
    );

    mocks.customBound.mockRejectedValueOnce(
      new Error('Bound dataset digest mismatch'),
    );

    await expect(f.execute()).rejects.toThrow(
      'Bound dataset digest mismatch',
    );

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
    expect(f.tx.auctionPlayer.updateMany).not.toHaveBeenCalled();
  });

  it('rejects activation readiness failure', async () => {
    const f = fixture('ALL_PLAYERS', 'CUSTOM_RETENTION', 'EXISTING_LEAGUE');

    mocks.inspectActivationReadiness.mockRejectedValueOnce(
      new Error('Activation readiness rejected'),
    );

    await expect(f.execute()).rejects.toThrow();

    expect(f.tx.auction.updateMany).not.toHaveBeenCalled();
  });
});
