import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';

import {
  loadFullyCustomisedLiveRtmContext,
  loadFullyCustomisedRtmOrigin,
} from './custom-retention-rtm-origin.js';

import {
  normalizeSharedAuctionRules,
} from './shared-auction-rules.js';

const auctionId = 'auction-a';
const digest = 'a'.repeat(64);

function fixture() {
  return {
    auctionId,
    draftRevision: 1,
    draftDigest: digest,
    payload: {
      schemaVersion: 1,
      auctionId,
      draftRevision: 1,
      draftDigest: digest,
      maximumSquadSize: 25,
      maximumRetentionSlots: 6,
      rtmEnabled: true,
      teams: [
        {
          teamCode: 'A',
          ownerUserId: 'owner-a',
          retainedCount: 1,
          rtmEntitlementIfFinalized: 5,
        },
        {
          teamCode: 'B',
          ownerUserId: 'owner-b',
          retainedCount: 0,
          rtmEntitlementIfFinalized: 6,
        },
      ],
      inventory: [
        {
          playerId: 'player-one',
          draftPlayerKey: 'upload-one',
          source: {
            draftPlayerKey: 'upload-one',
            previousTeamCode: 'A',
          },
          disposition: 'RETAINED',
          teamCode: 'A',
          rtmEligibleFormerTeamCode: null,
        },
        {
          playerId: 'player-two',
          draftPlayerKey: 'upload-two',
          source: {
            draftPlayerKey: 'upload-two',
            previousTeamCode: 'A',
          },
          disposition: 'AUCTION_POOL',
          teamCode: null,
          rtmEligibleFormerTeamCode: 'A',
        },
      ],
    },
    liveTeams: [
      { teamCode: 'A', ownerUserId: 'owner-a' },
      { teamCode: 'B', ownerUserId: 'owner-b' },
    ],
    liveInventory: [
      {
        playerId: 'player-one',
        draftPlayerKey: 'upload-one',
        disposition: 'RETAINED',
        hasPool: false,
        hasRetained: true,
        retainedTeamCode: 'A',
      },
      {
        playerId: 'player-two',
        draftPlayerKey: 'upload-two',
        disposition: 'AUCTION_POOL',
        hasPool: true,
        hasRetained: false,
        retainedTeamCode: null,
      },
    ],
  };
}

function transaction(rows: unknown[]) {
  return {
    $queryRaw: vi.fn().mockResolvedValue(rows),
  } as unknown as Prisma.TransactionClient;
}

describe('Fully Customised authoritative RTM origin', () => {
  it('uses materialized identities instead of upload keys', async () => {
    const tx = transaction([fixture()]);

    const result = await loadFullyCustomisedRtmOrigin(tx, auctionId);

    expect(result.slots.retentions).toEqual([
      { playerKey: 'player-one', teamCode: 'A' },
    ]);

    expect(result.poolPlayers).toEqual([
      {
        playerKey: 'player-two',
        rtmEligibleFormerTeamCode: 'A',
      },
    ]);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('rejects missing finalized provenance', async () => {
    await expect(
      loadFullyCustomisedRtmOrigin(transaction([]), auctionId),
    ).rejects.toThrow(/provenance/);
  });

  it('rejects a mismatched draft digest', async () => {
    const row = fixture();
    row.payload.draftDigest = 'b'.repeat(64);

    await expect(
      loadFullyCustomisedRtmOrigin(transaction([row]), auctionId),
    ).rejects.toThrow(/payload binding/);
  });

  it('rejects owner substitution', async () => {
    const row = fixture();
    row.liveTeams[0]!.ownerUserId = 'another-owner';

    await expect(
      loadFullyCustomisedRtmOrigin(transaction([row]), auctionId),
    ).rejects.toThrow(/owner reconciliation/);
  });

  it('rejects former-team substitution', async () => {
    const row = fixture();
    row.payload.inventory[1]!.rtmEligibleFormerTeamCode = 'B';

    await expect(
      loadFullyCustomisedRtmOrigin(transaction([row]), auctionId),
    ).rejects.toThrow(/former team provenance/);
  });

  it('rejects substituted scoped inventory keys', async () => {
    const row = fixture();
    row.liveInventory[1]!.draftPlayerKey = 'another-upload';

    await expect(
      loadFullyCustomisedRtmOrigin(transaction([row]), auctionId),
    ).rejects.toThrow(/scoped inventory/);
  });

  it('rejects incomplete materialized inventory', async () => {
    const row = fixture();
    row.liveInventory.pop();

    await expect(
      loadFullyCustomisedRtmOrigin(transaction([row]), auctionId),
    ).rejects.toThrow(/inventory reconciliation/);
  });

  it('rejects manipulated initial entitlement', async () => {
    const row = fixture();
    row.payload.teams[0]!.rtmEntitlementIfFinalized = 6;

    await expect(
      loadFullyCustomisedRtmOrigin(transaction([row]), auctionId),
    ).rejects.toThrow(/initial entitlement/);
  });
});

describe('Fully Customised live RTM context builder', () => {
  const verifiedRules = normalizeSharedAuctionRules({
    currency: 'INR',
    teamPurse: '100.00',
    minimumSquadSize: 2,
    maximumSquadSize: 25,
    maximumOverseasPlayers: null,
    bidIncrements: {
      mode: 'FIXED_EXACT',
      source: 'SYNTHETIC',
      tiers: [{ below: 50, increment: 5 }],
      aboveLastTier: { mode: 'FIXED', increment: 10 },
    },
  });

  function liveTx(options: {
    maximumSquadSize?: number;
    totalPurse?: string;
    poolBasePrice?: string;
    previousTeamOfPool?: string;
    teamCodes?: string[];
  } = {}) {
    const row = fixture();
    row.payload.maximumSquadSize = options.maximumSquadSize ?? 25;
    if (options.previousTeamOfPool) {
      row.payload.inventory[1]!.source.previousTeamCode =
        options.previousTeamOfPool;
      row.payload.inventory[1]!.rtmEligibleFormerTeamCode = null;
    }

    const totalPurse = new Prisma.Decimal(options.totalPurse ?? '100.00');
    const now = new Date();

    return {
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ id: auctionId }])
        .mockResolvedValueOnce([row]),
      auction: {
        findUnique: vi.fn().mockResolvedValue({
          id: auctionId,
          mode: 'CUSTOM',
          format: 'CUSTOM_RETENTION',
          status: 'ACTIVE',
          phase: 'BIDDING',
          configurationLockedAt: now,
          queueFinalizedAt: now,
          emergencyPausedAt: null,
          emergencyPauseRemainingMs: null,
          emergencyPausePhase: null,
          emergencyPausePlayerId: null,
          finalReviewStartedAt: null,
          finalReviewEndsAt: null,
        }),
      },
      auctionTeam: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'team-a',
            teamCode: 'A',
            ownerUserId: 'owner-a',
            retentionInitializedAt: now,
            totalPurse,
            retentionDeduction: new Prisma.Decimal('20.00'),
            retentionPurseAdjustment: new Prisma.Decimal('0.00'),
          },
          {
            id: 'team-b',
            teamCode: 'B',
            ownerUserId: 'owner-b',
            retentionInitializedAt: now,
            totalPurse,
            retentionDeduction: new Prisma.Decimal('0.00'),
            retentionPurseAdjustment: new Prisma.Decimal('0.00'),
          },
        ]),
      },
      auctionRetainedPlayer: {
        findMany: vi.fn().mockResolvedValue([{
          playerId: 'player-one',
          teamId: 'team-a',
          salary: new Prisma.Decimal('20.00'),
          purseDeduction: new Prisma.Decimal('20.00'),
          isOverseas: false,
        }]),
      },
      auctionPlayer: {
        findMany: vi.fn().mockResolvedValue([{
          playerId: 'player-two',
          basePrice: new Prisma.Decimal(options.poolBasePrice ?? '5.00'),
        }]),
      },
    } as unknown as Prisma.TransactionClient;
  }

  it('builds a deterministic verified CUSTOM live purchase context', async () => {
    const first = await loadFullyCustomisedLiveRtmContext(
      liveTx(), auctionId, verifiedRules,
    );
    const second = await loadFullyCustomisedLiveRtmContext(
      liveTx(), auctionId, verifiedRules,
    );

    expect(first.originDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(first.originDigest).toBe(second.originDigest);
    expect(first.purchaseContext.mode).toBe('CUSTOM');
    expect(first.purchaseContext.pool[0]).toEqual({
      playerId: 'player-two',
      basePrice: '5.00',
      isOverseas: null,
      formerTeamId: 'team-a',
    });
  });

  it('leaves formerTeamId null for a nonparticipating previous team', async () => {
    const result = await loadFullyCustomisedLiveRtmContext(
      liveTx({ previousTeamOfPool: 'REMOVED' }),
      auctionId,
      verifiedRules,
    );
    expect(result.purchaseContext.pool[0]?.formerTeamId).toBeNull();
  });

  it('rejects mismatched squad limits between provenance and live rules', async () => {
    await expect(
      loadFullyCustomisedLiveRtmContext(
        liveTx({ maximumSquadSize: 20 }),
        auctionId,
        verifiedRules,
      ),
    ).rejects.toThrow(/squad limit mismatch/);
  });

  it('rejects mismatched team purse between live DB and verified rules', async () => {
    await expect(
      loadFullyCustomisedLiveRtmContext(
        liveTx({ totalPurse: '150.00' }),
        auctionId,
        verifiedRules,
      ),
    ).rejects.toThrow(/team purse mismatch/);
  });
});
