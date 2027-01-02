import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import type { AuthenticatedSession } from '../auth/http/authenticated-session.service.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundOfficialRetentionSnapshots: vi.fn(),
}));

import { authorizeAuctionTransaction } from './auction-transactional-authorization.js';
import { loadBoundOfficialRetentionSnapshots } from './fresh-squad-bound-snapshot.js';
import {
  readAuthorizedInitializedOfficialRetentionState,
} from './official-retention-draft-api.service.js';

const auctionId = '11111111-1111-4111-8111-111111111111';
const hostUserId = '22222222-2222-4222-8222-222222222222';
const otherUserId = '33333333-3333-4333-8333-333333333333';
const sessionId = '44444444-4444-4444-8444-444444444444';
const rulebookId = '55555555-5555-4555-8555-555555555555';
const datasetId = '66666666-6666-4666-8666-666666666666';
const retainedPlayerId = '77777777-7777-4777-8777-777777777777';
const excludedRetainedPlayerId = '88888888-8888-4888-8888-888888888888';
const poolPlayerId = '99999999-9999-4999-8999-999999999999';
const lockedAt = new Date('2027-01-01T12:00:00.000Z');

const auth: AuthenticatedSession = {
  identity: {
    userId: hostUserId,
    sessionId,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  },
} as AuthenticatedSession;

function makeActor(userId = hostUserId) {
  return {
    userId,
    sessionId,
    emailVerified: true,
    sessionExpiresAt: Date.now() + 3600_000,
    auctionId,
    permission: 'WATCH' as const,
    teamId: null,
  };
}

function makeBound() {
  return {
    auction: {
      id: auctionId,
      format: 'OFFICIAL_RETENTION' as const,
      mode: 'EXISTING_LEAGUE' as const,
      status: 'DRAFT' as const,
      phase: 'IDLE' as const,
      leagueId: 'IPL',
      season: '2026',
      rulebookId,
      datasetId,
      leagueRulesId: null,
    },
    rulebook: {
      id: rulebookId,
      leagueId: 'IPL',
      season: '2026',
      version: 2,
      contentDigest: 'a'.repeat(64),
      currency: 'INR',
      teamPurse: '1200000000.00',
      minimumSquadSize: 18,
      maximumSquadSize: 25,
      maximumOverseasPlayers: 8,
    },
    dataset: {
      id: datasetId,
      leagueId: 'IPL',
      season: '2026',
      version: 3,
      contentDigest: 'b'.repeat(64),
      officialRetentionReady: true,
    },
    teams: [
      {
        datasetId,
        teamCode: 'MI',
        teamName: 'Mumbai Indians',
        officialTotalSpent: '180000000.00',
        officialRemainingPurse: '1020000000.00',
        officialRetainedCount: 1,
        officialOverseasCount: 0,
      },
      {
        datasetId,
        teamCode: 'CSK',
        teamName: 'Chennai Super Kings',
        officialTotalSpent: '0.00',
        officialRemainingPurse: '1200000000.00',
        officialRetainedCount: 0,
        officialOverseasCount: 0,
      },
      {
        datasetId,
        teamCode: 'RCB',
        teamName: 'Royal Challengers Bengaluru',
        officialTotalSpent: '150000000.00',
        officialRemainingPurse: '1050000000.00',
        officialRetainedCount: 1,
        officialOverseasCount: 0,
      },
    ],
    players: [
      {
        datasetId,
        playerId: retainedPlayerId,
        playerName: 'MI Retained Star',
        role: 'BATTER' as const,
        nationality: 'India',
        classification: 'CAPPED' as const,
        isOverseas: false,
        isIndianUncapped: false,
        historicalTeamCode: 'MI',
        officialRetainedTeamCode: 'MI',
        officialSalary: '180000000.00',
        officialRetentionDeduction: '180000000.00',
        basePrice: null,
        priceSource: null,
        isOfficialAuctionListed: false,
        isEligibleReleasedPlayer: false,
        officialSerial: null,
        officialSetNumber: null,
        officialSetCode: null,
        sourceEvidence: null,
      },
      {
        datasetId,
        playerId: excludedRetainedPlayerId,
        playerName: 'RCB Excluded Retained',
        role: 'ALL_ROUNDER' as const,
        nationality: 'India',
        classification: 'CAPPED' as const,
        isOverseas: false,
        isIndianUncapped: false,
        historicalTeamCode: 'RCB',
        officialRetainedTeamCode: 'RCB',
        officialSalary: '150000000.00',
        officialRetentionDeduction: '150000000.00',
        basePrice: null,
        priceSource: null,
        isOfficialAuctionListed: false,
        isEligibleReleasedPlayer: false,
        officialSerial: null,
        officialSetNumber: null,
        officialSetCode: null,
        sourceEvidence: null,
      },
      {
        datasetId,
        playerId: poolPlayerId,
        playerName: 'Pool Bowler',
        role: 'BOWLER' as const,
        nationality: 'Australia',
        classification: 'CAPPED' as const,
        isOverseas: true,
        isIndianUncapped: false,
        historicalTeamCode: null,
        officialRetainedTeamCode: null,
        officialSalary: null,
        officialRetentionDeduction: null,
        basePrice: '20000000.00',
        priceSource: 'OFFICIAL' as const,
        isOfficialAuctionListed: true,
        isEligibleReleasedPlayer: false,
        officialSerial: 1,
        officialSetNumber: 1,
        officialSetCode: 'M1',
        sourceEvidence: null,
      },
    ],
  };
}

function makePrisma(overrides: {
  auction?: Record<string, unknown> | null;
  teams?: Record<string, unknown>[];
  retained?: Record<string, unknown>[];
  queue?: Record<string, unknown>[];
  allocations?: Record<string, unknown>[];
} = {}) {
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    auction: {
      findUnique: vi.fn().mockResolvedValue(
        overrides.auction === undefined
          ? {
              id: auctionId,
              name: 'IPL 2026 Official Retention',
              hostUserId,
              mode: 'EXISTING_LEAGUE',
              format: 'OFFICIAL_RETENTION',
              status: 'DRAFT',
              phase: 'IDLE',
              rulebookId,
              datasetId,
              selectedTeams: ['MI', 'CSK'],
              excludedPlayerIds: [],
              queueMode: 'SET_WISE',
              configurationLockedAt: lockedAt,
              queueFinalizedAt: null,
            }
          : overrides.auction,
      ),
      updateMany: vi.fn(),
    },
    auctionTeam: {
      findMany: vi.fn().mockResolvedValue(
        overrides.teams ?? [
          {
            id: 'team-mi',
            auctionId,
            teamCode: 'MI',
            teamName: 'Mumbai Indians',
            totalPurse: new Prisma.Decimal('1200000000.00'),
            remainingPurse: new Prisma.Decimal('1020000000.00'),
            retentionDeduction: new Prisma.Decimal('180000000.00'),
            retentionPurseAdjustment: new Prisma.Decimal('0.00'),
            retentionInitializedAt: lockedAt,
          },
          {
            id: 'team-csk',
            auctionId,
            teamCode: 'CSK',
            teamName: 'Chennai Super Kings',
            totalPurse: new Prisma.Decimal('1200000000.00'),
            remainingPurse: new Prisma.Decimal('1200000000.00'),
            retentionDeduction: new Prisma.Decimal('0.00'),
            retentionPurseAdjustment: new Prisma.Decimal('0.00'),
            retentionInitializedAt: lockedAt,
          },
        ],
      ),
    },
    auctionRetainedPlayer: {
      findMany: vi.fn().mockResolvedValue(
        overrides.retained ?? [
          {
            auctionId,
            teamId: 'team-mi',
            playerId: retainedPlayerId,
            salary: new Prisma.Decimal('180000000.00'),
            purseDeduction: new Prisma.Decimal('180000000.00'),
            classification: 'CAPPED',
            isOverseas: false,
            retentionSlot: null,
          },
        ],
      ),
    },
    auctionPlayer: {
      findMany: vi.fn().mockResolvedValue(
        overrides.queue ?? [
          {
            auctionId,
            playerId: poolPlayerId,
            basePrice: new Prisma.Decimal('20000000.00'),
            queueOrder: 1,
            officialSerial: 1,
            setNumber: 1,
            setCode: 'M1',
            setAssignmentSource: 'OFFICIAL',
            status: 'QUEUED',
            teamId: null,
            soldPrice: null,
          },
        ],
      ),
    },
    auctionPlayerAllocation: {
      findMany: vi.fn().mockResolvedValue(
        overrides.allocations ?? [
          { auctionId, playerId: retainedPlayerId, allocationType: 'RETAINED' },
          { auctionId, playerId: poolPlayerId, allocationType: 'AUCTION_POOL' },
        ],
      ),
    },
  };

  return {
    prisma: {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) =>
        work(tx),
      ),
    } as unknown as Pick<PrismaClient, '$transaction'>,
    tx,
  };
}

describe('Official Retention post-initialization read-only recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authorizeAuctionTransaction).mockResolvedValue(makeActor());
    vi.mocked(loadBoundOfficialRetentionSnapshots).mockResolvedValue(
      makeBound() as unknown as Awaited<
        ReturnType<typeof loadBoundOfficialRetentionSnapshots>
      >,
    );
  });

  it('recovers reconciled initialized state without modifying persisted data', async () => {
    const { prisma, tx } = makePrisma();

    const result = await readAuthorizedInitializedOfficialRetentionState(
      prisma,
      auth,
      auctionId.toUpperCase(),
    );

    expect(authorizeAuctionTransaction).toHaveBeenCalledWith(
      tx,
      auth,
      { auctionId, permission: 'WATCH' },
    );
    expect(tx.auction.updateMany).not.toHaveBeenCalled();

    expect(result).toMatchObject({
      auctionId,
      name: 'IPL 2026 Official Retention',
      format: 'OFFICIAL_RETENTION',
      status: 'DRAFT',
      phase: 'IDLE',
      initialized: true,
      configurationLockedAt: lockedAt.toISOString(),
      queueFinalized: false,
      retainedPlayerCount: 1,
      excludedNonParticipatingRetainedCount: 1,
      eligiblePoolCount: 1,
    });
    expect(result.teams).toHaveLength(2);
    expect(result.teams.find(t => t.teamCode === 'MI')).toMatchObject({
      officialTotalSpent: '180000000.00',
      officialRemainingPurse: '1020000000.00',
      officialRetainedCount: 1,
      retainedPlayers: [
        {
          playerId: retainedPlayerId,
          playerName: 'MI Retained Star',
          officialRetentionDeduction: '180000000.00',
        },
      ],
    });
  });

  it('rejects non-host access with ForbiddenException', async () => {
    vi.mocked(authorizeAuctionTransaction).mockResolvedValue(makeActor(otherUserId));
    const { prisma } = makePrisma();

    await expect(
      readAuthorizedInitializedOfficialRetentionState(prisma, auth, auctionId),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects uninitialized drafts and non-OFFICIAL_RETENTION auctions with ConflictException', async () => {
    const uninitialized = makePrisma({
      auction: {
        id: auctionId,
        name: 'Draft',
        hostUserId,
        mode: 'EXISTING_LEAGUE',
        format: 'OFFICIAL_RETENTION',
        status: 'DRAFT',
        phase: 'IDLE',
        rulebookId,
        datasetId,
        selectedTeams: ['MI', 'CSK'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
        configurationLockedAt: null,
        queueFinalizedAt: null,
      },
    });

    await expect(
      readAuthorizedInitializedOfficialRetentionState(uninitialized.prisma, auth, auctionId),
    ).rejects.toBeInstanceOf(ConflictException);

    const wrongFormat = makePrisma({
      auction: {
        id: auctionId,
        name: 'Fresh',
        hostUserId,
        mode: 'EXISTING_LEAGUE',
        format: 'FRESH_SQUAD',
        status: 'DRAFT',
        phase: 'IDLE',
        rulebookId,
        datasetId,
        selectedTeams: ['MI', 'CSK'],
        excludedPlayerIds: [],
        queueMode: 'SET_WISE',
        configurationLockedAt: lockedAt,
        queueFinalizedAt: null,
      },
    });

    await expect(
      readAuthorizedInitializedOfficialRetentionState(wrongFormat.prisma, auth, auctionId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('fails closed on snapshot binding mismatch', async () => {
    const mismatched = makeBound();
    mismatched.rulebook.id = otherUserId;
    vi.mocked(loadBoundOfficialRetentionSnapshots).mockResolvedValue(
      mismatched as unknown as Awaited<
        ReturnType<typeof loadBoundOfficialRetentionSnapshots>
      >,
    );
    const { prisma } = makePrisma();

    await expect(
      readAuthorizedInitializedOfficialRetentionState(prisma, auth, auctionId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('fails closed when persisted team remaining purse drifts', async () => {
    const { prisma } = makePrisma({
      teams: [
        {
          id: 'team-mi',
          auctionId,
          teamCode: 'MI',
          teamName: 'Mumbai Indians',
          totalPurse: new Prisma.Decimal('1200000000.00'),
          remainingPurse: new Prisma.Decimal('999000000.00'),
          retentionDeduction: new Prisma.Decimal('180000000.00'),
          retentionPurseAdjustment: new Prisma.Decimal('0.00'),
          retentionInitializedAt: lockedAt,
        },
        {
          id: 'team-csk',
          auctionId,
          teamCode: 'CSK',
          teamName: 'Chennai Super Kings',
          totalPurse: new Prisma.Decimal('1200000000.00'),
          remainingPurse: new Prisma.Decimal('1200000000.00'),
          retentionDeduction: new Prisma.Decimal('0.00'),
          retentionPurseAdjustment: new Prisma.Decimal('0.00'),
          retentionInitializedAt: lockedAt,
        },
      ],
    });

    await expect(
      readAuthorizedInitializedOfficialRetentionState(prisma, auth, auctionId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('fails closed when retained player or allocation registry mismatches', async () => {
    const missingRetained = makePrisma({ retained: [] });
    await expect(
      readAuthorizedInitializedOfficialRetentionState(missingRetained.prisma, auth, auctionId),
    ).rejects.toBeInstanceOf(ConflictException);

    const missingAllocation = makePrisma({
      allocations: [
        { auctionId, playerId: retainedPlayerId, allocationType: 'RETAINED' },
      ],
    });
    await expect(
      readAuthorizedInitializedOfficialRetentionState(missingAllocation.prisma, auth, auctionId),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects invalid auction IDs before touching the database', async () => {
    const { prisma } = makePrisma();
    await expect(
      readAuthorizedInitializedOfficialRetentionState(prisma, auth, 'not-a-uuid'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(authorizeAuctionTransaction).not.toHaveBeenCalled();
  });
});
