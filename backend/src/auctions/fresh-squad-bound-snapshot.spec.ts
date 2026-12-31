import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  Prisma,
} from '../../generated/prisma/client.js';

vi.mock('./auction-snapshot-digest.js', async importOriginal => {
  const actual = await importOriginal<
    typeof import('./auction-snapshot-digest.js')
  >();

  return {
    ...actual,
    calculateRulebookDigest: vi.fn(
      () => 'a'.repeat(64),
    ),
    calculateDatasetDigest: vi.fn(
      () => 'b'.repeat(64),
    ),
  };
});

import {
  loadBoundFreshSquadSnapshots,
  loadBoundLiveFreshSquadSnapshots,
  loadBoundFinalReviewFreshSquadSnapshots,
  loadBoundPausedFreshSquadSnapshots,
} from './fresh-squad-bound-snapshot.js';

const auctionId =
  '10000000-0000-4000-8000-000000000001';

const rulebookId =
  '10000000-0000-4000-8000-000000000002';

const datasetId =
  '10000000-0000-4000-8000-000000000003';

const otherId =
  '10000000-0000-4000-8000-000000000004';

const playerId =
  '10000000-0000-4000-8000-000000000005';

const auction = {
  id: auctionId,
  mode: 'EXISTING_LEAGUE',
  format: 'FRESH_SQUAD',
  status: 'DRAFT',
  phase: 'IDLE',
  leagueId: 'IPL',
  season: '2026',
  rulebookId,
  datasetId,
  leagueRulesId: null,
};

const rulebook = {
  id: rulebookId,
  leagueId: 'IPL',
  season: '2026',
  format: 'FRESH_SQUAD',
  version: 1,
  teamPurse: new Prisma.Decimal('1250000000.00'),
  verifiedAt: new Date('2026-12-01T00:00:00Z'),
  contentDigest: 'a'.repeat(64),
};

const dataset = {
  id: datasetId,
  leagueId: 'IPL',
  season: '2026',
  version: 1,
  freshSquadReady: true,
  verifiedAt: new Date('2026-12-01T00:00:00Z'),
  contentDigest: 'b'.repeat(64),
};

const team = {
  datasetId,
  teamCode: 'TEST',
  teamName: 'Synthetic Team',
  officialTotalSpent: null,
  officialRemainingPurse: null,
};

const player = {
  datasetId,
  playerId,
  playerName: 'Synthetic Player',
  basePrice: new Prisma.Decimal('3000000.00'),
  officialSalary: null,
  officialRetentionDeduction: null,
};

const queryRaw = vi.fn();
const findAuction = vi.fn();
const findRulebook = vi.fn();
const findDataset = vi.fn();
const findTeams = vi.fn();
const findPlayers = vi.fn();

const findLatestRulebook = vi.fn();
const findLatestDataset = vi.fn();

const tx = {
  $queryRaw: queryRaw,
  auction: {
    findUnique: findAuction,
  },
  auctionRulebook: {
    findUnique: findRulebook,
    findFirst: findLatestRulebook,
  },
  auctionDataset: {
    findUnique: findDataset,
    findFirst: findLatestDataset,
  },
  auctionDatasetTeam: {
    findMany: findTeams,
  },
  auctionDatasetPlayer: {
    findMany: findPlayers,
  },
} as unknown as Prisma.TransactionClient;

describe('permanently bound Fresh Squad snapshot loader', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    queryRaw.mockResolvedValue([
      { isolation: 'repeatable read' },
    ]);

    findAuction.mockResolvedValue(auction);
    findRulebook.mockResolvedValue(rulebook);
    findDataset.mockResolvedValue(dataset);
    findTeams.mockResolvedValue([team]);
    findPlayers.mockResolvedValue([player]);
  });

  it('loads permanently bound snapshots during paused bidding', async () => {
    findAuction.mockResolvedValue({
      ...auction,
      status: 'PAUSED',
      phase: 'BIDDING',
    });

    const result = await loadBoundPausedFreshSquadSnapshots(
      tx, auctionId,
    );

    expect(result.rulebook.version).toBe(1);
    expect(result.dataset.version).toBe(1);
    expect(result.players[0].basePrice).toBe('3000000.00');
    expect(Object.isFrozen(result)).toBe(true);

    expect(findRulebook).toHaveBeenCalledWith({
      where: { id: rulebookId },
    });

    expect(findDataset).toHaveBeenCalledWith({
      where: { id: datasetId },
    });

    expect(findLatestRulebook).not.toHaveBeenCalled();
    expect(findLatestDataset).not.toHaveBeenCalled();
  });

  it('preserves active-only snapshot restrictions during pause', async () => {
    findAuction.mockResolvedValue({
      ...auction,
      status: 'PAUSED',
      phase: 'BIDDING',
    });

    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow();
  });

  it.each([
    { status: 'ACTIVE', phase: 'BIDDING' },
    { status: 'DRAFT', phase: 'IDLE' },
    { status: 'COMPLETED', phase: 'FINISHED' },
    { status: 'PAUSED', phase: 'SET_PREPARATION' },
    { status: 'PAUSED', phase: 'FINAL_REVIEW' },
  ])('rejects incompatible paused snapshot state %j', async patch => {
    findAuction.mockResolvedValue({
      ...auction,
      ...patch,
    });

    await expect(
      loadBoundPausedFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow();

    expect(findRulebook).not.toHaveBeenCalled();
  });

  it('rejects missing paused snapshot binding', async () => {
    findAuction.mockResolvedValue({
      ...auction,
      status: 'PAUSED',
      phase: 'BIDDING',
      datasetId: null,
    });

    await expect(
      loadBoundPausedFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow();
  });

  it('loads exact permanently bound versions without latest-version queries', async () => {
    const result = await loadBoundFreshSquadSnapshots(
      tx,
      auctionId,
    );

    expect(findRulebook).toHaveBeenCalledExactlyOnceWith({
      where: { id: rulebookId },
    });

    expect(findDataset).toHaveBeenCalledExactlyOnceWith({
      where: { id: datasetId },
    });

    expect(findTeams).toHaveBeenCalledExactlyOnceWith({
      where: { datasetId },
    });

    expect(findPlayers).toHaveBeenCalledExactlyOnceWith({
      where: { datasetId },
    });

    expect(findLatestRulebook).not.toHaveBeenCalled();
    expect(findLatestDataset).not.toHaveBeenCalled();

    expect(result.rulebook.teamPurse).toBe('1250000000.00');
    expect(result.players[0].basePrice).toBe('3000000.00');
    expect(result.rulebook.version).toBe(1);
    expect(result.dataset.version).toBe(1);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('rejects missing auction identities', async () => {
    findAuction.mockResolvedValue(null);

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid Fresh Squad initialization draft/i);

    expect(findRulebook).not.toHaveBeenCalled();
  });

  it('rejects an auction outside its initialization state', async () => {
    findAuction.mockResolvedValue({
      ...auction,
      status: 'ACTIVE',
    });

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid Fresh Squad initialization draft/i);
  });

  it('rejects a missing permanent snapshot reference', async () => {
    findAuction.mockResolvedValue({
      ...auction,
      datasetId: null,
    });

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/missing permanent snapshot binding/i);
  });

  it('rejects a different returned snapshot identity', async () => {
    findRulebook.mockResolvedValue({
      ...rulebook,
      id: otherId,
    });

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/bound snapshot identity mismatch/i);
  });

  it('rejects mismatched league-season scope', async () => {
    findDataset.mockResolvedValue({
      ...dataset,
      season: '2027',
    });

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid verified bound snapshot metadata/i);
  });

  it('rejects a dataset without Fresh Squad readiness', async () => {
    findDataset.mockResolvedValue({
      ...dataset,
      freshSquadReady: false,
    });

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid verified bound snapshot metadata/i);
  });

  it('rejects a bound rulebook digest mismatch', async () => {
    findRulebook.mockResolvedValue({
      ...rulebook,
      contentDigest: 'f'.repeat(64),
    });

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/bound rulebook digest mismatch/i);

    expect(findPlayers).not.toHaveBeenCalled();
  });

  it('rejects a bound dataset digest mismatch', async () => {
    findDataset.mockResolvedValue({
      ...dataset,
      contentDigest: 'f'.repeat(64),
    });

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/bound dataset digest mismatch/i);
  });

  it('rejects cross-dataset inventory rows', async () => {
    findPlayers.mockResolvedValue([{
      ...player,
      datasetId: otherId,
    }]);

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/cross-dataset inventory reference/i);
  });

  it('rejects duplicate dataset player identities', async () => {
    findPlayers.mockResolvedValue([
      player,
      player,
    ]);

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/duplicate bound inventory identity/i);
  });

  it('rejects inadequate transaction isolation before loading snapshots', async () => {
    queryRaw.mockResolvedValue([
      { isolation: 'read committed' },
    ]);

    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/consistent transaction isolation/i);

    expect(findAuction).not.toHaveBeenCalled();
    expect(findRulebook).not.toHaveBeenCalled();
  });
});


describe('permanently bound live Fresh Squad snapshots', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryRaw.mockResolvedValue([
      { isolation: 'repeatable read' },
    ]);
    findAuction.mockResolvedValue({
      ...auction,
      status: 'ACTIVE',
      phase: 'BIDDING',
    });
    findRulebook.mockResolvedValue(rulebook);
    findDataset.mockResolvedValue(dataset);
    findTeams.mockResolvedValue([team]);
    findPlayers.mockResolvedValue([player]);
  });

  it.each(['BIDDING', 'SET_PREPARATION'])(
    'loads exact verified snapshots during %s',
    async phase => {
      findAuction.mockResolvedValue({
        ...auction,
        status: 'ACTIVE',
        phase,
      });

      const result =
        await loadBoundLiveFreshSquadSnapshots(tx, auctionId);

      expect(result.auction.phase).toBe(phase);
      expect(result.rulebook.id).toBe(rulebookId);
      expect(result.dataset.id).toBe(datasetId);
      expect(findLatestRulebook).not.toHaveBeenCalled();
      expect(findLatestDataset).not.toHaveBeenCalled();
      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it.each([
    ['DRAFT', 'IDLE'],
    ['ACTIVE', 'IDLE'],
    ['ACTIVE', 'FINISHED'],
    ['ACTIVE', 'UNSOLD_NOMINATION'],
    ['PAUSED', 'BIDDING'],
    ['COMPLETED', 'FINISHED'],
    ['CANCELLED', 'BIDDING'],
  ])('rejects %s / %s', async (status, phase) => {
    findAuction.mockResolvedValue({
      ...auction, status, phase,
    });

    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid Fresh Squad live auction state/i);

    expect(findRulebook).not.toHaveBeenCalled();
  });

  it.each([
    { format: null },
    { format: 'OFFICIAL_RETENTION' },
    { mode: 'CUSTOM' },
    { leagueRulesId: otherId },
    { id: otherId },
  ])('rejects incompatible auction identity or scope: %j',
    async overrides => {
      findAuction.mockResolvedValue({
        ...auction,
        status: 'ACTIVE',
        phase: 'BIDDING',
        ...overrides,
      });

      await expect(
        loadBoundLiveFreshSquadSnapshots(tx, auctionId),
      ).rejects.toThrow(/invalid Fresh Squad live auction state/i);

      expect(findRulebook).not.toHaveBeenCalled();
    },
  );

  it('preserves the draft-only entry point', async () => {
    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid Fresh Squad initialization draft/i);
  });

  it('rejects missing permanent binding', async () => {
    findAuction.mockResolvedValue({
      ...auction,
      status: 'ACTIVE',
      phase: 'BIDDING',
      datasetId: null,
    });

    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/missing permanent snapshot binding/i);
  });

  it('rejects rulebook digest mismatch', async () => {
    findRulebook.mockResolvedValue({
      ...rulebook,
      contentDigest: 'f'.repeat(64),
    });

    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/bound rulebook digest mismatch/i);
  });

  it('rejects dataset digest mismatch', async () => {
    findDataset.mockResolvedValue({
      ...dataset,
      contentDigest: 'f'.repeat(64),
    });

    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/bound dataset digest mismatch/i);
  });

  it('rejects cross-dataset inventory', async () => {
    findPlayers.mockResolvedValue([
      { ...player, datasetId: otherId },
    ]);

    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/cross-dataset inventory reference/i);
  });

  it('rejects duplicate inventory identities', async () => {
    findPlayers.mockResolvedValue([player, player]);

    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/duplicate bound inventory identity/i);
  });

  it('rejects inadequate transaction isolation', async () => {
    queryRaw.mockResolvedValue([
      { isolation: 'read committed' },
    ]);

    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/consistent transaction isolation/i);

    expect(findAuction).not.toHaveBeenCalled();
  });
});


describe('permanently bound Fresh Squad final review snapshots', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    queryRaw.mockResolvedValue([
      { isolation: 'serializable' },
    ]);

    findAuction.mockResolvedValue({
      ...auction,
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
    });

    findRulebook.mockResolvedValue(rulebook);
    findDataset.mockResolvedValue(dataset);
    findTeams.mockResolvedValue([team]);
    findPlayers.mockResolvedValue([player]);
  });

  it('loads only the permanently bound verified snapshots', async () => {
    const result =
      await loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId);

    expect(result.auction.phase).toBe('FINAL_REVIEW');
    expect(result.rulebook.teamPurse).toBe('1250000000.00');

    expect(findRulebook).toHaveBeenCalledExactlyOnceWith({
      where: { id: rulebookId },
    });

    expect(findDataset).toHaveBeenCalledExactlyOnceWith({
      where: { id: datasetId },
    });

    expect(findLatestRulebook).not.toHaveBeenCalled();
    expect(findLatestDataset).not.toHaveBeenCalled();
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    ['DRAFT', 'IDLE'],
    ['ACTIVE', 'IDLE'],
    ['ACTIVE', 'BIDDING'],
    ['ACTIVE', 'SET_PREPARATION'],
    ['ACTIVE', 'UNSOLD_NOMINATION'],
    ['ACTIVE', 'FINISHED'],
    ['PAUSED', 'FINAL_REVIEW'],
    ['COMPLETED', 'FINISHED'],
    ['COMPLETED', 'FINAL_REVIEW'],
    ['CANCELLED', 'FINAL_REVIEW'],
  ])('rejects %s / %s', async (status, phase) => {
    findAuction.mockResolvedValue({
      ...auction, status, phase,
    });

    await expect(
      loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid Fresh Squad final review state/i);

    expect(findRulebook).not.toHaveBeenCalled();
  });

  it('preserves the existing live loader restriction', async () => {
    await expect(
      loadBoundLiveFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid Fresh Squad live auction state/i);

    expect(findRulebook).not.toHaveBeenCalled();
  });

  it('preserves the existing draft loader restriction', async () => {
    await expect(
      loadBoundFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid Fresh Squad initialization draft/i);

    expect(findRulebook).not.toHaveBeenCalled();
  });

  it.each([
    { format: null },
    { format: 'OFFICIAL_RETENTION' },
    { format: 'CUSTOM_RETENTION' },
    { mode: 'CUSTOM' },
    { leagueRulesId: otherId },
  ])('rejects unsupported auction configuration %j', async patch => {
    findAuction.mockResolvedValue({
      ...auction,
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
      ...patch,
    });

    await expect(
      loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/invalid Fresh Squad final review state/i);

    expect(findRulebook).not.toHaveBeenCalled();
  });

  it('rejects a missing permanent snapshot binding', async () => {
    findAuction.mockResolvedValue({
      ...auction,
      status: 'ACTIVE',
      phase: 'FINAL_REVIEW',
      datasetId: null,
    });

    await expect(
      loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/missing permanent snapshot binding/i);
  });

  it('rejects a corrupted rulebook digest', async () => {
    findRulebook.mockResolvedValue({
      ...rulebook,
      contentDigest: 'f'.repeat(64),
    });

    await expect(
      loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/bound rulebook digest mismatch/i);
  });

  it('rejects a corrupted dataset digest', async () => {
    findDataset.mockResolvedValue({
      ...dataset,
      contentDigest: 'f'.repeat(64),
    });

    await expect(
      loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/bound dataset digest mismatch/i);
  });

  it('rejects cross-dataset player inventory', async () => {
    findPlayers.mockResolvedValue([
      { ...player, datasetId: otherId },
    ]);

    await expect(
      loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/cross-dataset inventory reference/i);
  });

  it('rejects duplicate player inventory', async () => {
    findPlayers.mockResolvedValue([player, player]);

    await expect(
      loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow(/duplicate bound inventory identity/i);
  });

  it('rejects an insufficient transaction isolation level', async () => {
    queryRaw.mockResolvedValue([
      { isolation: 'read committed' },
    ]);

    await expect(
      loadBoundFinalReviewFreshSquadSnapshots(tx, auctionId),
    ).rejects.toThrow();

    expect(findAuction).not.toHaveBeenCalled();
  });
});
