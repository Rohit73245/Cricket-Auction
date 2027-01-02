import { ConflictException, ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  loadOfficialSnapshots: vi.fn(),
  buildOfficialPlan: vi.fn(),
  resolveCustomRules: vi.fn(),
  inspectReadiness: vi.fn(),
}));

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: mocks.authorize,
}));

vi.mock('./fresh-squad-bound-snapshot.js', () => ({
  loadBoundOfficialRetentionSnapshots: mocks.loadOfficialSnapshots,
}));

vi.mock('./official-retention-initialization-plan.js', () => ({
  buildOfficialRetentionDraftPlan: mocks.buildOfficialPlan,
}));

vi.mock('./fully-customised-live-rules.js', () => ({
  resolveFullyCustomisedLiveRules: mocks.resolveCustomRules,
}));

vi.mock('./custom-retention-runtime-integration.js', () => ({
  inspectRetentionQueueFinalizationReadiness: mocks.inspectReadiness,
}));

import {
  finalizeAuthorizedCustomRetentionQueue,
  finalizeAuthorizedExistingLeagueCustomRetentionQueue,
  finalizeAuthorizedOfficialRetentionQueue,
} from './retention-queue-finalization.service.js';

const auctionId = '11111111-1111-4111-8111-111111111111';
const hostId = '22222222-2222-4222-8222-222222222222';
const lockedAt = new Date('2027-01-01T10:00:00.000Z');
const finalizedAt = new Date('2027-01-01T10:05:00.000Z');

const auth = {
  identity: {
    userId: hostId,
    sessionId: 'sess-1',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  },
  session: {},
} as any;

function decimal(val: string) {
  return { toFixed: () => val };
}

function makeActor(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    auctionId,
    permission: 'START',
    emailVerified: true,
    userId: hostId,
    sessionId: 'sess-1',
    sessionExpiresAt: Date.now() + 3600_000,
    ...overrides,
  };
}

function makePrisma(tx: Record<string, any>) {
  return {
    $transaction: vi.fn(async (cb: (t: any) => Promise<any>) => cb(tx)),
  } as any;
}

describe('Retention queue finalization services', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authorize.mockResolvedValue(makeActor());
  });

  it('finalizes Official Retention queue preserving more than 6 official retained players', async () => {
    const retainedPlayers = Array.from({ length: 8 }, (_, idx) => ({
      playerId: `p-ret-${idx}`,
      teamCode: idx < 4 ? 'MI' : 'CSK',
      salary: '10000000.00',
      retentionDeduction: '10000000.00',
    }));

    mocks.loadOfficialSnapshots.mockResolvedValue({
      auction: { id: auctionId },
      rulebook: { id: 'rb-1', teamPurse: '1200000000.00', maximumSquadSize: 25 },
      dataset: { id: 'ds-1' },
      teams: [],
      players: [],
    });

    mocks.buildOfficialPlan.mockReturnValue({
      retention: {
        teams: [
          { teamCode: 'MI', totalPurse: '1200000000.00', retentionDeduction: '40000000.00', remainingPurse: '1160000000.00' },
          { teamCode: 'CSK', totalPurse: '1200000000.00', retentionDeduction: '40000000.00', remainingPurse: '1160000000.00' },
        ],
        retainedPlayers,
      },
      queue: {
        players: [
          { playerId: 'p-q-1', basePrice: '20000000.00', queueOrder: 1, officialSerial: 1, setNumber: 1, setCode: 'M1', setAssignmentSource: 'OFFICIAL' },
        ],
      },
    });

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ nowMs: BigInt(finalizedAt.getTime()) }]),
      auction: {
        findUnique: vi.fn()
          .mockResolvedValueOnce({
            id: auctionId,
            hostUserId: hostId,
            format: 'OFFICIAL_RETENTION',
            mode: 'EXISTING_LEAGUE',
            status: 'DRAFT',
            phase: 'IDLE',
            rulebookId: 'rb-1',
            datasetId: 'ds-1',
            selectedTeams: ['MI', 'CSK'],
            excludedPlayerIds: [],
            queueMode: 'SET_WISE',
            configurationLockedAt: lockedAt,
            queueFinalizedAt: null,
          })
          .mockResolvedValueOnce({ id: auctionId, queueFinalizedAt: finalizedAt }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionTeam: {
        findMany: vi.fn().mockResolvedValue([
          { id: 't-mi', teamCode: 'MI', totalPurse: decimal('1200000000.00'), retentionDeduction: decimal('40000000.00'), remainingPurse: decimal('1160000000.00'), retentionPurseAdjustment: decimal('0.00'), retentionInitializedAt: lockedAt },
          { id: 't-csk', teamCode: 'CSK', totalPurse: decimal('1200000000.00'), retentionDeduction: decimal('40000000.00'), remainingPurse: decimal('1160000000.00'), retentionPurseAdjustment: decimal('0.00'), retentionInitializedAt: lockedAt },
        ]),
      },
      auctionRetainedPlayer: {
        findMany: vi.fn().mockResolvedValue(
          retainedPlayers.map(r => ({
            playerId: r.playerId,
            teamId: r.teamCode === 'MI' ? 't-mi' : 't-csk',
            salary: decimal(r.salary),
            purseDeduction: decimal(r.retentionDeduction),
            retentionSlot: null,
          })),
        ),
      },
      auctionPlayer: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'ap-1',
            auctionId,
            playerId: 'p-q-1',
            basePrice: decimal('20000000.00'),
            queueOrder: 1,
            officialSerial: 1,
            setNumber: 1,
            setCode: 'M1',
            setAssignmentSource: 'OFFICIAL',
            status: 'QUEUED',
            teamId: null,
            soldPrice: null,
            biddingStartedAt: null,
            biddingEndsAt: null,
            completedAt: null,
          },
        ]),
      },
      auctionPlayerAllocation: {
        findMany: vi.fn().mockResolvedValue([
          ...retainedPlayers.map(r => ({ auctionId, playerId: r.playerId, allocationType: 'RETAINED' })),
          { auctionId, playerId: 'p-q-1', allocationType: 'AUCTION_POOL' },
        ]),
      },
      bid: { count: vi.fn().mockResolvedValue(0) },
    };

    const result = await finalizeAuthorizedOfficialRetentionQueue(makePrisma(tx), auth, auctionId);
    expect(result.retainedPlayerCount).toBe(8);
    expect(result.queuedPlayerCount).toBe(1);
    expect(result.setCount).toBe(1);
    expect(result.queueFinalizedAt).toBe(finalizedAt.toISOString());
    expect(tx.auction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ queueFinalizedAt: null }),
      }),
    );
  });

  it('rejects duplicate queue finalization on already-locked Existing League Custom Retention', async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          id: auctionId,
          hostUserId: hostId,
          format: 'CUSTOM_RETENTION',
          mode: 'EXISTING_LEAGUE',
          status: 'DRAFT',
          phase: 'IDLE',
          configurationLockedAt: lockedAt,
          queueFinalizedAt: finalizedAt,
        }),
      },
    };

    await expect(
      finalizeAuthorizedExistingLeagueCustomRetentionQueue(makePrisma(tx), auth, auctionId),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects non-host queue finalization attempt', async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          id: auctionId,
          hostUserId: 'different-host-id',
          format: 'OFFICIAL_RETENTION',
          mode: 'EXISTING_LEAGUE',
          status: 'DRAFT',
          phase: 'IDLE',
          configurationLockedAt: lockedAt,
          queueFinalizedAt: null,
        }),
      },
    };

    await expect(
      finalizeAuthorizedOfficialRetentionQueue(makePrisma(tx), auth, auctionId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects Fully Customised queue finalization when authoritative live rules are unavailable', async () => {
    mocks.resolveCustomRules.mockRejectedValueOnce(new Error('missing authoritative persisted fields'));

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          id: auctionId,
          hostUserId: hostId,
          format: 'CUSTOM_RETENTION',
          mode: 'CUSTOM',
          status: 'DRAFT',
          phase: 'IDLE',
          configurationLockedAt: lockedAt,
          queueFinalizedAt: null,
        }),
      },
    };

    await expect(
      finalizeAuthorizedCustomRetentionQueue(makePrisma(tx), auth, auctionId),
    ).rejects.toThrow(/missing authoritative persisted fields/);
  });

  it.each(['ALL_PLAYERS', null] as const)('validates persisted custom queue mode %s', async (persistedMode) => {
    mocks.resolveCustomRules.mockResolvedValueOnce({ maximumOverseasPlayers: null });
    mocks.inspectReadiness.mockResolvedValueOnce({ queueMode: 'ALL_PLAYERS' });

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ nowMs: BigInt(finalizedAt.getTime()) }]),
      auction: {
        findUnique: vi.fn()
          .mockResolvedValueOnce({
            id: auctionId,
            hostUserId: hostId,
            format: 'CUSTOM_RETENTION',
            mode: 'CUSTOM',
            status: 'DRAFT',
            phase: 'IDLE',
            configurationLockedAt: lockedAt,
            queueMode: persistedMode,
            queueFinalizedAt: null,
          })
          .mockResolvedValueOnce({ id: auctionId, queueFinalizedAt: finalizedAt }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auctionTeam: {
        findMany: vi.fn().mockResolvedValue([
          { id: 't1', ownerUserId: 'u1', retentionInitializedAt: lockedAt },
          { id: 't2', ownerUserId: 'u2', retentionInitializedAt: lockedAt },
        ]),
      },
      auctionRetainedPlayer: {
        findMany: vi.fn().mockResolvedValue([{ playerId: 'p-ret-1' }]),
      },
      auctionPlayer: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'ap-1',
            auctionId,
            playerId: 'p-pool-1',
            queueOrder: 1,
            status: 'QUEUED',
            setNumber: null,
            setCode: null,
            teamId: null,
            soldPrice: null,
            biddingStartedAt: null,
            biddingEndsAt: null,
            completedAt: null,
          },
        ]),
      },
      auctionPlayerAllocation: {
        findMany: vi.fn().mockResolvedValue([
          { auctionId, playerId: 'p-ret-1', allocationType: 'RETAINED' },
          { auctionId, playerId: 'p-pool-1', allocationType: 'AUCTION_POOL' },
        ]),
      },
      bid: { count: vi.fn().mockResolvedValue(0) },
    };

    if (persistedMode === null) {
      await expect(finalizeAuthorizedCustomRetentionQueue(makePrisma(tx), auth, auctionId)).rejects.toThrow('Missing custom queue mode.');
      expect(tx.auction.updateMany).not.toHaveBeenCalled();
      return;
    }
    const result = await finalizeAuthorizedCustomRetentionQueue(makePrisma(tx), auth, auctionId);
    expect(result.mode).toBe('CUSTOM');
    expect(result.queueMode).toBe('ALL_PLAYERS');
    expect(result.queuedPlayerCount).toBe(1);
    expect(result.retainedPlayerCount).toBe(1);
  });
});
