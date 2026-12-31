import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  readAuthorizedFreshSquadSetup,
} from './fresh-squad-setup-read.js';

const mocks = vi.hoisted(() => ({
  lockActor: vi.fn(),
  loadBound: vi.fn(),
}));

vi.mock('./auction-locked-session.js', () => ({
  lockAndValidateAuctionActor: mocks.lockActor,
}));

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundFreshSquadSnapshots: mocks.loadBound,
}));

describe('Authorized Fresh Squad setup read', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const host = '22222222-2222-4222-8222-222222222222';
  const session = '33333333-3333-4333-8333-333333333333';
  const rulebook = '44444444-4444-4444-8444-444444444444';
  const dataset = '55555555-5555-4555-8555-555555555555';

  const draft = {
    id,
    name: 'Fresh Squad Test',
    hostUserId: host,
    mode: 'EXISTING_LEAGUE',
    format: 'FRESH_SQUAD',
    status: 'DRAFT',
    phase: 'IDLE',
    visibility: 'PRIVATE',
    leagueId: 'IPL',
    season: '2026',
    rulebookId: rulebook,
    datasetId: dataset,
    selectedTeams: [],
    queueMode: null,
    excludedPlayerIds: null,
    configurationLockedAt: null,
    queueFinalizedAt: null,
  };

  const tx = {
    $queryRaw: vi.fn(),
    auction: {
      findUnique: vi.fn(),
    },
    auctionTeam: {
      findMany: vi.fn(),
    },
    auctionPlayer: {
      count: vi.fn(),
    },
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaService, '$transaction'>;

  let authenticated: AuthenticatedSession;

  function actor() {
    return {
      userId: host,
      sessionId: session,
      emailVerified: true,
      sessionExpiresAt: Date.now() + 60000,
    };
  }

  function bound() {
    return {
      rulebook: {
        id: rulebook,
        version: 1,
        contentDigest: 'a'.repeat(64),
        currency: 'INR',
        teamPurse: '1200000000.00',
        minimumSquadSize: 18,
        maximumSquadSize: 25,
        maximumOverseasPlayers: 8,
        sourceEvidence: 'internal-only',
      },
      dataset: {
        id: dataset,
        version: 1,
        contentDigest: 'b'.repeat(64),
        revision: 1n,
        sourceEvidence: 'internal-only',
      },
      teams: [{
        teamCode: 'MI',
        teamName: 'Mumbai Indians',
        sourceEvidence: 'internal-only',
      }],
      players: [{
        playerId: 'official-player-1',
        playerName: 'Synthetic Player',
        nationality: 'India',
        basePrice: '2000000.00',
        sourceEvidence: 'internal-only',
      }],
    };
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

    mocks.lockActor.mockResolvedValue(actor());
    mocks.loadBound.mockResolvedValue(bound());

    tx.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id }]);

    tx.auction.findUnique.mockResolvedValue({ ...draft });
    tx.auctionTeam.findMany.mockResolvedValue([]);
    tx.auctionPlayer.count.mockResolvedValue(0);
  });

  const read = (auctionId = id) =>
    readAuthorizedFreshSquadSetup(
      prisma,
      authenticated,
      auctionId,
    );

  it('returns the authorized permanently bound setup', async () => {
    const result = await read();

    expect(result.auction.id).toBe(id);
    expect(result.rulebook.id).toBe(rulebook);
    expect(result.dataset.id).toBe(dataset);
    expect(result.rulebook.teamPurse).toBe('1200000000.00');
    expect(result.officialTeams).toHaveLength(1);
    expect(result.officialPlayers).toHaveLength(1);
    expect(result.initializedPlayerCount).toBe(0);

    expect(mocks.loadBound).toHaveBeenCalledWith(tx, id);
  });

  it('uses a serializable transaction', async () => {
    await read();

    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        isolationLevel: 'Serializable',
      }),
    );
  });

  it('rejects malformed IDs before opening a transaction', async () => {
    await expect(read('../legacy')).rejects.toThrow();

    expect(transaction).not.toHaveBeenCalled();
  });

  it('normalizes uppercase auction IDs', async () => {
    const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    const lower = upper.toLowerCase();

    tx.$queryRaw.mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: lower }]);

    tx.auction.findUnique.mockResolvedValue({
      ...draft,
      id: lower,
    });

    const result = await read(upper);

    expect(result.auction.id).toBe(lower);
    expect(mocks.loadBound).toHaveBeenCalledWith(tx, lower);
  });

  it('rejects another host before loading snapshots', async () => {
    tx.auction.findUnique.mockResolvedValue({
      ...draft,
      hostUserId: 'another-host',
    });

    await expect(read()).rejects.toThrow();

    expect(mocks.loadBound).not.toHaveBeenCalled();
    expect(tx.auctionTeam.findMany).not.toHaveBeenCalled();
  });

  it('rejects missing auctions', async () => {
    tx.auction.findUnique.mockResolvedValue(null);

    await expect(read()).rejects.toThrow();
    expect(mocks.loadBound).not.toHaveBeenCalled();
  });

  it.each([
    { format: null },
    { format: 'OFFICIAL_RETENTION' },
    { mode: 'CUSTOM' },
    { status: 'ACTIVE' },
    { phase: 'LIVE' },
    { visibility: 'PUBLIC' },
    { rulebookId: null },
    { datasetId: null },
  ])('rejects incompatible draft state: %j', async patch => {
    tx.auction.findUnique.mockResolvedValue({
      ...draft,
      ...patch,
    });

    await expect(read()).rejects.toThrow();
    expect(mocks.loadBound).not.toHaveBeenCalled();
  });

  it('rejects an expired database session', async () => {
    mocks.lockActor.mockResolvedValue({
      ...actor(),
      sessionExpiresAt: Date.now() - 1000,
    });

    await expect(read()).rejects.toThrow();

    expect(tx.auction.findUnique).not.toHaveBeenCalled();
    expect(mocks.loadBound).not.toHaveBeenCalled();
  });

  it('rejects an expired access token', async () => {
    authenticated = {
      ...authenticated,
      identity: {
        ...authenticated.identity,
        expiresAt: Math.floor(Date.now() / 1000) - 1,
      },
    };

    await expect(read()).rejects.toThrow();
    expect(mocks.loadBound).not.toHaveBeenCalled();
  });

  it('rejects an unverified actor', async () => {
    mocks.lockActor.mockResolvedValue({
      ...actor(),
      emailVerified: false,
    });

    await expect(read()).rejects.toThrow();
    expect(mocks.loadBound).not.toHaveBeenCalled();
  });

  it('rejects a mismatched session identity', async () => {
    mocks.lockActor.mockResolvedValue({
      ...actor(),
      sessionId: 'different-session',
    });

    await expect(read()).rejects.toThrow();
    expect(mocks.loadBound).not.toHaveBeenCalled();
  });

  it('rejects a mismatched bound dataset', async () => {
    const snapshot = bound();

    snapshot.dataset.id = 'different-dataset';

    mocks.loadBound.mockResolvedValue(snapshot);

    await expect(read()).rejects.toThrow();
    expect(tx.auctionTeam.findMany).not.toHaveBeenCalled();
  });

  it('rejects a mismatched bound rulebook', async () => {
    const snapshot = bound();

    snapshot.rulebook.id = 'different-rulebook';

    mocks.loadBound.mockResolvedValue(snapshot);

    await expect(read()).rejects.toThrow();
    expect(tx.auctionTeam.findMany).not.toHaveBeenCalled();
  });

  it('fails closed when snapshot verification fails', async () => {
    mocks.loadBound.mockRejectedValue(
      new Error('Bound dataset digest mismatch'),
    );

    await expect(read()).rejects.toThrow();

    expect(tx.auctionTeam.findMany).not.toHaveBeenCalled();
  });

  it('rejects session expiry during inventory retrieval', async () => {
    const activeActor = actor();

    mocks.lockActor.mockResolvedValue(activeActor);

    mocks.loadBound.mockImplementation(async () => {
      activeActor.sessionExpiresAt = Date.now() - 1000;
      return bound();
    });

    await expect(read()).rejects.toThrow();
  });

  it('excludes internal source evidence and revisions', async () => {
    const result = await read();
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('sourceEvidence');
    expect(serialized).not.toContain('internal-only');
    expect(serialized).not.toContain('revision');
  });

  it('preserves exact initialized purse values', async () => {
    tx.auctionTeam.findMany.mockResolvedValue([{
      id: 'initialized-team',
      teamCode: 'MI',
      teamName: 'Mumbai Indians',
      totalPurse: {
        toFixed: () => '1200000000.00',
      },
      remainingPurse: {
        toFixed: () => '1200000000.00',
      },
      retentionDeduction: {
        toFixed: () => '0.00',
      },
    }]);

    tx.auctionPlayer.count.mockResolvedValue(250);

    const result = await read();

    expect(result.initializedTeams[0]?.totalPurse)
      .toBe('1200000000.00');

    expect(result.initializedTeams[0]?.remainingPurse)
      .toBe('1200000000.00');

    expect(result.initializedTeams[0]?.retentionDeduction)
      .toBe('0.00');

    expect(result.initializedPlayerCount).toBe(250);
  });

  it('fails closed when transaction completion fails', async () => {
    transaction.mockImplementationOnce(async callback => {
      await callback(tx);
      throw new Error('Synthetic transaction failure');
    });

    await expect(read()).rejects.toThrow(
      'Synthetic transaction failure',
    );
  });
});
