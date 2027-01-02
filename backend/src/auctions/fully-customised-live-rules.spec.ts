import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../../generated/prisma/client.js';

import { canonicalSnapshotJson } from './auction-snapshot-digest.js';
import {
  assertFullyCustomisedRulesHaveNoOverseasLimit,
  FullyCustomisedLiveRulesUnavailableError,
  loadFullyCustomisedPersistedRuleFacts,
  resolveFullyCustomisedLiveRules,
} from './fully-customised-live-rules.js';
import { calculateExactNextBid } from './shared-auction-rules.js';

const auctionId = '11111111-1111-4111-8111-111111111111';
const digest = 'a'.repeat(64);

function settingsDigest(settings: unknown): string {
  return createHash('sha256')
    .update(canonicalSnapshotJson({
      domain: 'cricket:retention-settings:v1',
      auctionId,
      draftRevision: 2,
      draftDigest: digest,
      value: settings,
    }))
    .digest('hex');
}

function makeRow(overrides: {
  mode?: string;
  format?: string | null;
  rulebookId?: string | null;
  leagueRulesId?: string | null;
  datasetId?: string | null;
  queueMode?: string | null;
  bidIncrements?: unknown;
  configurationLockedAt?: Date | null;
  draftCurrency?: string;
  draftPurse?: string;
  provenanceCurrency?: string;
  minimumSquadSize?: number;
  maximumSquadSize?: number;
  maximumRetentionSlots?: number;
  minimumRetentionPrice?: string;
  rtmEnabled?: boolean;
  provenanceQueueMode?: string;
  maximumOverseasPlayers?: number | null;
  liveRulesVersion?: number;
  provenanceBidIncrements?: unknown;
  decisionSettings?: unknown;
  decisionConfigDigest?: string | null;
  liveOwner?: string;
  livePurse?: string;
  draftDigest?: string;
  provenanceDraftDigest?: string;
} = {}) {
  const draftDigest = overrides.draftDigest ?? digest;
  const provenancePayload: Record<string, unknown> = {
    schemaVersion: 1,
    auctionId,
    draftRevision: 2,
    draftDigest: overrides.provenanceDraftDigest ?? draftDigest,
    currency: overrides.provenanceCurrency ?? 'INR',
    minimumRetentionPrice: overrides.minimumRetentionPrice ?? '1000000.00',
    maximumSquadSize: overrides.maximumSquadSize ?? 25,
    maximumRetentionSlots: overrides.maximumRetentionSlots ?? 6,
    rtmEnabled: overrides.rtmEnabled ?? true,
    queueMode: overrides.provenanceQueueMode ?? 'SET_WISE',
    teams: [
      {
        teamCode: 'A',
        teamName: 'Alpha',
        ownerUserId: 'owner-a',
        totalPurse: '100000000.00',
      },
      {
        teamCode: 'B',
        teamName: 'Beta',
        ownerUserId: 'owner-b',
        totalPurse: '100000000.00',
      },
    ],
  };

  if (Object.prototype.hasOwnProperty.call(overrides, 'minimumSquadSize')) {
    provenancePayload.minimumSquadSize = overrides.minimumSquadSize;
  }
  if (Object.prototype.hasOwnProperty.call(overrides, 'provenanceBidIncrements')) {
    provenancePayload.bidIncrements = overrides.provenanceBidIncrements;
  }
  if (Object.prototype.hasOwnProperty.call(overrides, 'liveRulesVersion')) {
    provenancePayload.liveRulesVersion = overrides.liveRulesVersion;
  }
  if (Object.prototype.hasOwnProperty.call(overrides, 'maximumOverseasPlayers')) {
    provenancePayload.maximumOverseasPlayers = overrides.maximumOverseasPlayers;
  }

  return {
    auctionId,
    mode: overrides.mode ?? 'CUSTOM',
    format: overrides.format === undefined ? 'CUSTOM_RETENTION' : overrides.format,
    rulebookId: overrides.rulebookId === undefined ? null : overrides.rulebookId,
    leagueRulesId:
      overrides.leagueRulesId === undefined ? null : overrides.leagueRulesId,
    datasetId: overrides.datasetId === undefined ? null : overrides.datasetId,
    queueMode: overrides.queueMode === undefined ? 'SET_WISE' : overrides.queueMode,
    bidIncrements:
      overrides.bidIncrements === undefined ? null : overrides.bidIncrements,
    configurationLockedAt:
      overrides.configurationLockedAt === undefined
        ? new Date('2027-01-01T10:00:00.000Z')
        : overrides.configurationLockedAt,
    draftRevision: 2,
    draftDigest,
    draftPayload: {
      auctionId,
      mode: 'CUSTOM',
      format: 'CUSTOM_RETENTION',
      currency: overrides.draftCurrency ?? 'INR',
      teamPurse: overrides.draftPurse ?? '100000000.00',
    },
    provenancePayload,
    decisionSettings: overrides.decisionSettings ?? null,
    decisionConfigDigest: overrides.decisionConfigDigest ?? null,
    liveTeams: [
      {
        teamCode: 'A',
        ownerUserId: overrides.liveOwner ?? 'owner-a',
        totalPurse: overrides.livePurse ?? '100000000.00',
      },
      {
        teamCode: 'B',
        ownerUserId: 'owner-b',
        totalPurse: '100000000.00',
      },
    ],
  };
}

function mockTx(rows: unknown[]) {
  return {
    $queryRaw: vi.fn().mockResolvedValue(rows),
  } as unknown as Prisma.TransactionClient;
}

describe('Fully Customised authoritative rule loader', () => {
  it('fails closed without inventing defaults for legacy v1 finalized provenance', async () => {
    const facts = await loadFullyCustomisedPersistedRuleFacts(
      mockTx([makeRow()]),
      auctionId,
    );

    expect(facts).toEqual({
      auctionId,
      draftRevision: 2,
      draftDigest: digest,
      currency: 'INR',
      teamPurse: 10000000000n,
      minimumSquadSize: null,
      maximumSquadSize: 25,
      maximumOverseasPlayers: null,
      maximumRetentionSlots: 6,
      minimumRetentionPrice: 100000000n,
      rtmEnabled: true,
      queueMode: 'SET_WISE',
      bidIncrements: null,
      missingPersistedFields: ['minimumSquadSize', 'bidIncrements'],
    });

    await expect(
      resolveFullyCustomisedLiveRules(mockTx([makeRow()]), auctionId),
    ).rejects.toBeInstanceOf(FullyCustomisedLiveRulesUnavailableError);
  });

  it('resolves authoritative FIXED bid increments with digest-verified decision config', async () => {
    const bidIncrements = { mode: 'FIXED' as const, increment: '500000.00' };
    const decisionSettings = {
      maximumSquadSize: 25,
      maximumRetentionSlots: 6,
      minimumRetentionPrice: '1000000.00',
      rtmEnabled: true,
      queueMode: 'SET_WISE',
      removedTeamCodes: [],
      minimumSquadSize: 15,
      bidIncrements,
    };

    const rules = await resolveFullyCustomisedLiveRules(
      mockTx([makeRow({
        liveRulesVersion: 1,
        minimumSquadSize: 15,
        maximumOverseasPlayers: null,
        provenanceBidIncrements: bidIncrements,
        decisionSettings,
        decisionConfigDigest: settingsDigest(decisionSettings),
      })]),
      auctionId,
    );

    expect(rules.minimumSquadSize).toBe(15);
    expect(rules.maximumSquadSize).toBe(25);
    expect(rules.maximumOverseasPlayers).toBeNull();
    expect(calculateExactNextBid(rules, 100000000n, 100000000n)).toBe(150000000n);
  });

  it('resolves authoritative TIERED bid increments with digest-verified decision config', async () => {
    const bidIncrements = {
      mode: 'TIERED' as const,
      tiers: [
        { below: '10000000.00', increment: '500000.00' },
        { below: '50000000.00', increment: '2000000.00' },
      ],
      aboveLastTier: { mode: 'FIXED' as const, increment: '5000000.00' },
    };
    const decisionSettings = {
      maximumSquadSize: 25,
      maximumRetentionSlots: 6,
      minimumRetentionPrice: '1000000.00',
      rtmEnabled: true,
      queueMode: 'SET_WISE',
      removedTeamCodes: [],
      minimumSquadSize: 12,
      bidIncrements,
    };

    const rules = await resolveFullyCustomisedLiveRules(
      mockTx([makeRow({
        liveRulesVersion: 1,
        minimumSquadSize: 12,
        maximumOverseasPlayers: null,
        provenanceBidIncrements: bidIncrements,
        decisionSettings,
        decisionConfigDigest: settingsDigest(decisionSettings),
      })]),
      auctionId,
    );

    expect(rules.minimumSquadSize).toBe(12);
    expect(rules.maximumOverseasPlayers).toBeNull();
    expect(calculateExactNextBid(rules, 200000000n, 500000000n)).toBe(550000000n);
    expect(calculateExactNextBid(rules, 200000000n, 1000000000n)).toBe(1200000000n);
    expect(calculateExactNextBid(rules, 200000000n, 5000000000n)).toBe(5500000000n);
  });

  it('rejects tampered decision configuration digest or mismatched rules', async () => {
    const bidIncrements = { mode: 'FIXED' as const, increment: '500000.00' };
    const decisionSettings = {
      maximumSquadSize: 25,
      maximumRetentionSlots: 6,
      minimumRetentionPrice: '1000000.00',
      rtmEnabled: true,
      queueMode: 'SET_WISE',
      removedTeamCodes: [],
      minimumSquadSize: 15,
      bidIncrements,
    };

    await expect(
      resolveFullyCustomisedLiveRules(
        mockTx([makeRow({
          liveRulesVersion: 1,
          minimumSquadSize: 15,
          provenanceBidIncrements: bidIncrements,
          decisionSettings,
          decisionConfigDigest: 'f'.repeat(64),
        })]),
        auctionId,
      ),
    ).rejects.toThrow(/digest mismatch/);

    const altered = { ...decisionSettings, minimumSquadSize: 11 };
    await expect(
      resolveFullyCustomisedLiveRules(
        mockTx([makeRow({
          liveRulesVersion: 1,
          minimumSquadSize: 15,
          provenanceBidIncrements: bidIncrements,
          decisionSettings: altered,
          decisionConfigDigest: settingsDigest(altered),
        })]),
        auctionId,
      ),
    ).rejects.toThrow(/rules mismatch/);
  });

  it('rejects partial persisted live rules (minimumSquadSize without bidIncrements)', async () => {
    await expect(
      loadFullyCustomisedPersistedRuleFacts(
        mockTx([makeRow({ minimumSquadSize: 12 })]),
        auctionId,
      ),
    ).rejects.toThrow(/incomplete persisted live rules/);
  });

  it('rejects missing provenance, mutable Auction.bidIncrements, and tampered bindings', async () => {
    await expect(
      loadFullyCustomisedPersistedRuleFacts(mockTx([]), auctionId),
    ).rejects.toThrow(/missing finalized auction provenance/);

    await expect(
      loadFullyCustomisedPersistedRuleFacts(
        mockTx([makeRow({ bidIncrements: { mode: 'FIXED_EXACT' } })]),
        auctionId,
      ),
    ).rejects.toThrow(/unexpected mutable Auction\.bidIncrements/);

    await expect(
      loadFullyCustomisedPersistedRuleFacts(
        mockTx([makeRow({ provenanceDraftDigest: 'b'.repeat(64) })]),
        auctionId,
      ),
    ).rejects.toThrow(/identity mismatch/);

    await expect(
      loadFullyCustomisedPersistedRuleFacts(
        mockTx([makeRow({ livePurse: '150000000.00' })]),
        auctionId,
      ),
    ).rejects.toThrow(/owner or purse mismatch/);

    await expect(
      loadFullyCustomisedPersistedRuleFacts(
        mockTx([makeRow({ provenanceCurrency: 'USD' })]),
        auctionId,
      ),
    ).rejects.toThrow(/currency mismatch/);

    await expect(
      loadFullyCustomisedPersistedRuleFacts(
        mockTx([makeRow({ queueMode: 'ALL_PLAYERS' })]),
        auctionId,
      ),
    ).rejects.toThrow(/queueMode mismatch/);
  });

  it('rejects any overseas restriction injected into Fully Customised provenance or live rules', async () => {
    await expect(
      loadFullyCustomisedPersistedRuleFacts(
        mockTx([makeRow({ maximumOverseasPlayers: 8 })]),
        auctionId,
      ),
    ).rejects.toThrow(/overseas restriction/);

    expect(() =>
      assertFullyCustomisedRulesHaveNoOverseasLimit({ maximumOverseasPlayers: null }),
    ).not.toThrow();

    expect(() =>
      assertFullyCustomisedRulesHaveNoOverseasLimit({ maximumOverseasPlayers: 8 }),
    ).toThrow(/overseas restriction/);
  });
});
