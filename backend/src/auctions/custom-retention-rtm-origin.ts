import { createHash } from 'node:crypto';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  canonicalSnapshotJson,
} from './auction-snapshot-digest.js';

import {
  assertSharedAuctionMutationAllowed,
} from './shared-auction-mutation.policy.js';

import {
  exactAuctionMoney,
  type SharedAuctionRules,
} from './shared-auction-rules.js';

import {
  exactSnapshotDecimal,
} from './auction-snapshot-publication-prisma.js';

import type {
  VerifiedRtmPurchaseContext,
} from './custom-retention-rtm-purchase.js';

import {
  calculateCustomRetentionSlots,
} from './custom-retention-slot-policy.js';

type SlotInput =
  Parameters<typeof calculateCustomRetentionSlots>[0];

type Row = Record<string, unknown>;

function reject(reason: string): never {
  throw new Error(`Invalid authoritative RTM origin: ${reason}`);
}

function object(value: unknown): Row {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) reject('invalid stored object');

  return value as Row;
}

function list(value: unknown): Row[] {
  if (!Array.isArray(value)) reject('invalid stored array');
  return value.map(object);
}

function text(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value
  ) reject('invalid stored text');

  return value;
}

function integer(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) reject('invalid stored integer');

  return value;
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') reject('invalid stored flag');
  return value;
}

export interface FullyCustomisedRtmOrigin {
  readonly auctionId: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly slots: SlotInput;
  readonly poolPlayers: readonly Readonly<{
    playerKey: string;
    rtmEligibleFormerTeamCode: string | null;
  }>[];
}

/**
 * Internal transaction-only origin loader.
 *
 * It reads the immutable initialization facts and reconciles them
 * against the materialized auction inventory. It does not permit
 * an RTM action, authenticate a user or determine settled RTM
 * history. The caller must authorize the actor first and use the
 * same auction transaction for subsequent eligibility evaluation.
 *
 * No client-supplied player, owner or entitlement is accepted.
 */
export async function loadFullyCustomisedRtmOrigin(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<FullyCustomisedRtmOrigin> {
  const rows = await tx.$queryRaw<Array<{
    auctionId: string;
    draftRevision: number;
    draftDigest: string;
    payload: unknown;
    liveTeams: unknown;
    liveInventory: unknown;
  }>>`
    SELECT
      a.id::text AS "auctionId",
      p."draftRevision",
      p."draftDigest",
      p.payload,
      (
        SELECT COALESCE(
          jsonb_agg(jsonb_build_object(
            'teamCode', t."teamCode",
            'ownerUserId', t."ownerUserId"
          )), '[]'::jsonb
        )
        FROM public."AuctionTeam" t
        WHERE t."auctionId" = a.id
      ) AS "liveTeams",
      (
        SELECT COALESCE(
          jsonb_agg(jsonb_build_object(
            'playerId', x."playerId",
            'draftPlayerKey', i."draftPlayerKey",
            'disposition', x."allocationType"::text,
            'hasPool', q.id IS NOT NULL,
            'hasRetained', r.id IS NOT NULL,
            'retainedTeamCode', rt."teamCode"
          )), '[]'::jsonb
        )
        FROM public."AuctionPlayerAllocation" x
        LEFT JOIN public."AuctionCustomRetentionInventoryIdentity" i
          ON i."auctionId" = x."auctionId"
          AND i."playerId" = x."playerId"
        LEFT JOIN public."AuctionPlayer" q
          ON q."auctionId" = x."auctionId"
          AND q."playerId" = x."playerId"
        LEFT JOIN public."AuctionRetainedPlayer" r
          ON r."auctionId" = x."auctionId"
          AND r."playerId" = x."playerId"
        LEFT JOIN public."AuctionTeam" rt
          ON rt."auctionId" = r."auctionId"
          AND rt.id = r."teamId"
        WHERE x."auctionId" = a.id
      ) AS "liveInventory"
    FROM public."Auction" a
    JOIN public."AuctionCustomRetentionFinalizationProvenance" p
      ON p."auctionId" = a.id
    JOIN public."AuctionCustomRetentionDraft" d
      ON d."auctionId" = a.id
      AND d.revision = p."draftRevision"
      AND d."contentDigest" = p."draftDigest"
    WHERE a.id = ${auctionId}::uuid
      AND a.mode = 'CUSTOM'
      AND a.format = 'CUSTOM_RETENTION'
      AND a."configurationLockedAt" IS NOT NULL
    FOR UPDATE OF a
  `;

  if (rows.length !== 1) reject('missing finalized provenance');

  const row = rows[0]!;

  if (
    row.auctionId !== auctionId ||
    integer(row.draftRevision) < 1 ||
    !/^[0-9a-f]{64}$/.test(text(row.draftDigest))
  ) reject('auction or revision binding');

  const payload = object(row.payload);

  if (
    payload.schemaVersion !== 1 ||
    payload.auctionId !== auctionId ||
    payload.draftRevision !== row.draftRevision ||
    payload.draftDigest !== row.draftDigest
  ) reject('payload binding');

  const storedTeams = list(payload.teams);
  const liveTeams = list(row.liveTeams);

  const teamCodes = storedTeams.map(team => text(team.teamCode));

  if (
    teamCodes.length < 2 ||
    new Set(teamCodes).size !== teamCodes.length ||
    liveTeams.length !== storedTeams.length
  ) reject('participating team reconciliation');

  const liveOwners = new Map(
    liveTeams.map(team => [
      text(team.teamCode), text(team.ownerUserId),
    ]),
  );

  if (liveOwners.size !== liveTeams.length) {
    reject('duplicate live team');
  }

  for (const team of storedTeams) {
    if (
      liveOwners.get(text(team.teamCode)) !== text(team.ownerUserId)
    ) reject('owner reconciliation');
  }

  const rtmEnabled = flag(payload.rtmEnabled);

  const inventory = list(payload.inventory);
  const currentInventory = list(row.liveInventory);

  const materialized = new Map(
    currentInventory.map(entry => [
      text(entry.playerId), entry,
    ]),
  );

  if (
    inventory.length !== currentInventory.length ||
    materialized.size !== currentInventory.length
  ) reject('inventory reconciliation');

  const seenPlayers = new Set<string>();
  const seenKeys = new Set<string>();

  const previousPlayers: Array<
    SlotInput['previousPlayers'][number]
  > = [];

  const retentions: Array<
    SlotInput['retentions'][number]
  > = [];

  const poolPlayers: Array<{
    playerKey: string;
    rtmEligibleFormerTeamCode: string | null;
  }> = [];

  for (const entry of inventory) {
    const playerId = text(entry.playerId);
    const draftKey = text(entry.draftPlayerKey);
    const originalPlayer = object(entry.source);
    const formerCode = text(originalPlayer.previousTeamCode);

    if (
      seenPlayers.has(playerId) ||
      seenKeys.has(draftKey) ||
      originalPlayer.draftPlayerKey !== draftKey
    ) reject('duplicate or substituted inventory identity');

    seenPlayers.add(playerId);
    seenKeys.add(draftKey);

    const actual = materialized.get(playerId);

    if (
      !actual ||
      actual.draftPlayerKey !== draftKey ||
      actual.disposition !== entry.disposition
    ) reject('scoped inventory mismatch');

    previousPlayers.push({
      playerKey: playerId,
      previousTeamCode: formerCode,
    });

    if (entry.disposition === 'RETAINED') {
      if (
        entry.teamCode !== formerCode ||
        !teamCodes.includes(formerCode) ||
        entry.rtmEligibleFormerTeamCode !== null ||
        actual.hasRetained !== true ||
        actual.hasPool !== false ||
        actual.retainedTeamCode !== formerCode
      ) reject('retained player origin');

      retentions.push({
        playerKey: playerId,
        teamCode: formerCode,
      });

      continue;
    }

    if (
      entry.disposition !== 'AUCTION_POOL' ||
      actual.hasPool !== true ||
      actual.hasRetained !== false ||
      actual.retainedTeamCode !== null
    ) reject('auction pool origin');

    const eligibleCode =
      rtmEnabled && teamCodes.includes(formerCode)
        ? formerCode
        : null;

    if (entry.rtmEligibleFormerTeamCode !== eligibleCode) {
      reject('former team provenance mismatch');
    }

    poolPlayers.push({
      playerKey: playerId,
      rtmEligibleFormerTeamCode: eligibleCode,
    });
  }

  const slots: SlotInput = {
    rules: {
      mode: 'CUSTOM',
      maximumSquadSize: integer(payload.maximumSquadSize),
      maximumRetentionSlots: integer(payload.maximumRetentionSlots),
      rtmEnabled,
    },
    teamCodes,
    previousPlayers,
    retentions,
  };

  const initial = calculateCustomRetentionSlots(slots);

  for (const stored of storedTeams) {
    const computed = initial.teams.find(
      team => team.teamCode === stored.teamCode,
    );

    if (
      !computed ||
      computed.retainedCount !== integer(stored.retainedCount) ||
      computed.rtmEntitlementIfFinalized !==
        integer(stored.rtmEntitlementIfFinalized)
    ) reject('initial entitlement reconciliation');
  }

  return Object.freeze({
    auctionId,
    draftRevision: row.draftRevision,
    draftDigest: row.draftDigest,
    slots: Object.freeze({
      ...slots,
      rules: Object.freeze(slots.rules),
      teamCodes: Object.freeze(teamCodes),
      previousPlayers: Object.freeze(
        previousPlayers.map(player => Object.freeze(player)),
      ),
      retentions: Object.freeze(
        retentions.map(selection => Object.freeze(selection)),
      ),
    }),
    poolPlayers: Object.freeze(
      poolPlayers.map(player => Object.freeze(player)),
    ),
  });
}


/**
 * Explicit transaction-only live provenance boundary.
 * This does not construct a live financial rulebook or grant RTM.
 */
export async function loadFullyCustomisedLiveRtmOrigin(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<FullyCustomisedRtmOrigin> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM public."Auction"
    WHERE id = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (locked.length !== 1 || locked[0]?.id !== auctionId) {
    reject('live auction lock');
  }

  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.mode !== 'CUSTOM' ||
    auction.format !== 'CUSTOM_RETENTION' ||
    auction.status !== 'ACTIVE' ||
    auction.phase !== 'BIDDING' ||
    !auction.configurationLockedAt ||
    !auction.queueFinalizedAt ||
    auction.emergencyPausedAt !== null ||
    auction.finalReviewStartedAt !== null
  ) reject('invalid fully customised live context');

  assertSharedAuctionMutationAllowed(auction, 'BIDDING');

  return loadFullyCustomisedRtmOrigin(tx, auctionId);
}

/**
 * Fully Customised live RTM origin + purchase context builder.
 *
 * Caller must authorize the actor before calling and supply verified
 * server-side live `SharedAuctionRules` (because
 * `AuctionCustomRetentionFinalizationProvenance` does not store bid
 * increments, minimum squad size, or overseas caps). Never derive
 * `verifiedRules` from client HTTP input.
 */
export async function loadFullyCustomisedLiveRtmContext(
  tx: Prisma.TransactionClient,
  auctionId: string,
  verifiedRules: SharedAuctionRules,
): Promise<Readonly<{
  origin: FullyCustomisedRtmOrigin;
  originDigest: string;
  purchaseContext: VerifiedRtmPurchaseContext;
}>> {
  const origin = await loadFullyCustomisedLiveRtmOrigin(tx, auctionId);

  if (
    !verifiedRules ||
    verifiedRules.bidMode !== 'FIXED_EXACT' ||
    verifiedRules.teamPurse <= 0n ||
    !Number.isSafeInteger(verifiedRules.minimumSquadSize) ||
    verifiedRules.minimumSquadSize < 0
  ) {
    reject('invalid verified custom live rules');
  }

  if (
    origin.slots.rules.maximumSquadSize !== verifiedRules.maximumSquadSize
  ) {
    reject('custom squad limit mismatch');
  }

  const [teams, retained, pooled] = await Promise.all([
    tx.auctionTeam.findMany({ where: { auctionId } }),
    tx.auctionRetainedPlayer.findMany({ where: { auctionId } }),
    tx.auctionPlayer.findMany({ where: { auctionId } }),
  ]);

  const teamByCode = new Map(teams.map(team => [team.teamCode, team]));
  const teamById = new Map(teams.map(team => [team.id, team]));
  const retainedByPlayer = new Map(retained.map(row => [row.playerId, row]));
  const poolByPlayer = new Map(pooled.map(row => [row.playerId, row]));

  if (
    teamByCode.size !== teams.length ||
    teams.length !== origin.slots.teamCodes.length ||
    retainedByPlayer.size !== retained.length ||
    poolByPlayer.size !== pooled.length
  ) {
    reject('incomplete custom live inventory');
  }

  const verifiedTeams = origin.slots.teamCodes.map(code => {
    const team = teamByCode.get(code);

    if (
      !team ||
      !team.ownerUserId ||
      !team.retentionInitializedAt
    ) {
      return reject('missing initialized custom participating team');
    }

    const totalPurse = exactSnapshotDecimal(team.totalPurse);
    const retentionDeduction = exactSnapshotDecimal(team.retentionDeduction);
    const retentionPurseAdjustment =
      exactSnapshotDecimal(team.retentionPurseAdjustment);

    if (
      typeof totalPurse !== 'string' ||
      typeof retentionDeduction !== 'string' ||
      typeof retentionPurseAdjustment !== 'string' ||
      exactAuctionMoney(totalPurse) !== verifiedRules.teamPurse
    ) {
      return reject('custom team purse mismatch');
    }

    return Object.freeze({
      id: team.id,
      teamCode: team.teamCode,
      ownerUserId: team.ownerUserId,
      totalPurse,
      retentionDeduction,
      retentionPurseAdjustment,
    });
  });

  const poolRtmById = new Map(
    origin.poolPlayers.map(row => [row.playerKey, row.rtmEligibleFormerTeamCode]),
  );

  if (poolRtmById.size !== pooled.length) {
    reject('custom pool provenance mismatch');
  }

  const verifiedPool = pooled.map(player => {
    if (!poolRtmById.has(player.playerId)) {
      return reject('unexpected custom pool player');
    }

    const basePrice = exactSnapshotDecimal(player.basePrice);
    if (typeof basePrice !== 'string' || exactAuctionMoney(basePrice) <= 0n) {
      return reject('invalid custom pool base price');
    }

    const formerCode = poolRtmById.get(player.playerId) ?? null;
    const formerTeam = formerCode === null ? null : teamByCode.get(formerCode);

    if (formerCode !== null && !formerTeam) {
      return reject('unknown custom former team');
    }

    return Object.freeze({
      playerId: player.playerId,
      basePrice,
      // Custom pool rows do not carry DatasetPlayer.isOverseas; live rule
      // enforcement fails closed if maximumOverseasPlayers !== null.
      isOverseas: null as boolean | null,
      formerTeamId: formerTeam?.id ?? null,
    });
  });

  const verifiedRetained = retained.map(player => {
    const team = teamById.get(player.teamId);
    const salary = exactSnapshotDecimal(player.salary);
    const purseDeduction = exactSnapshotDecimal(player.purseDeduction);

    if (
      !team ||
      typeof salary !== 'string' ||
      typeof purseDeduction !== 'string' ||
      typeof player.isOverseas !== 'boolean'
    ) {
      return reject('invalid custom retained player materialization');
    }

    return Object.freeze({
      playerId: player.playerId,
      teamId: team.id,
      salary,
      purseDeduction,
      isOverseas: player.isOverseas,
    });
  });

  const originDigest = createHash('sha256')
    .update(canonicalSnapshotJson({
      domain: 'cricket:fully-customised-live-rtm-origin:v1',
      auctionId,
      draftRevision: origin.draftRevision,
      draftDigest: origin.draftDigest,
      rtmEnabled:
        origin.slots.rules.mode === 'CUSTOM'
          ? origin.slots.rules.rtmEnabled
          : false,
      maximumSquadSize: origin.slots.rules.maximumSquadSize,
      maximumRetentionSlots:
        origin.slots.rules.mode === 'CUSTOM'
          ? origin.slots.rules.maximumRetentionSlots
          : 6,
      currency: verifiedRules.currency,
      teamPurse: verifiedRules.teamPurse.toString(),
      minimumSquadSize: verifiedRules.minimumSquadSize,
      maximumOverseasPlayers: verifiedRules.maximumOverseasPlayers,
    }))
    .digest('hex');

  const purchaseContext: VerifiedRtmPurchaseContext = Object.freeze({
    auctionId,
    mode: 'CUSTOM',
    rules: verifiedRules,
    teams: Object.freeze(verifiedTeams),
    pool: Object.freeze(verifiedPool),
    retained: Object.freeze(verifiedRetained),
  });

  return Object.freeze({
    origin,
    originDigest,
    purchaseContext,
  });
}
