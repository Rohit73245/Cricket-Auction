import { ConflictException } from '@nestjs/common';
import { loadVerifiedCustomFreshQueueDraft } from './fully-customised-fresh-squad-persistence.js';

import { createHash } from 'node:crypto';

import type {
  Prisma,
} from '../../generated/prisma/client.js';

import {
  canonicalSnapshotJson,
} from './auction-snapshot-digest.js';

import {
  toSharedAuctionRulesForCustomRetention,
  validateCustomRetentionLiveRuleSettings,
  type CustomRetentionBidIncrements,
} from './custom-retention-live-rules.policy.js';

import {
  exactAuctionMoney,
  type SharedAuctionRules,
} from './shared-auction-rules.js';

export type FullyCustomisedMissingRuleField =
  | 'minimumSquadSize'
  | 'bidIncrements';

export interface FullyCustomisedPersistedRuleFacts {
  readonly auctionId: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly currency: string;
  readonly teamPurse: bigint;
  readonly minimumSquadSize: number | null;
  readonly maximumSquadSize: number;
  readonly maximumOverseasPlayers: null;
  readonly maximumRetentionSlots: number;
  readonly minimumRetentionPrice: bigint;
  readonly rtmEnabled: boolean;
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
  readonly bidIncrements: CustomRetentionBidIncrements | null;
  readonly missingPersistedFields: readonly FullyCustomisedMissingRuleField[];
}

export class FullyCustomisedLiveRulesUnavailableError extends Error {
  readonly missingFields: readonly FullyCustomisedMissingRuleField[];

  constructor(
    missingFields: readonly FullyCustomisedMissingRuleField[] = Object.freeze([
      'minimumSquadSize',
      'bidIncrements',
    ]),
  ) {
    super(
      `Fully Customised live rules unavailable: missing authoritative persisted fields (${missingFields.join(', ')}).`,
    );
    this.name = 'FullyCustomisedLiveRulesUnavailableError';
    this.missingFields = Object.freeze([...missingFields]);
  }
}

type Row = Record<string, unknown>;

function reject(reason: string): never {
  throw new Error(`Invalid Fully Customised rule provenance: ${reason}`);
}

function asObject(value: unknown, field: string): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    reject(`invalid ${field}`);
  }
  return value as Row;
}

function asArray(value: unknown, field: string): Row[] {
  if (!Array.isArray(value)) {
    reject(`invalid ${field}`);
  }
  return value.map(item => asObject(item, `${field} entry`));
}

function nonEmptyText(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value
  ) {
    reject(`invalid ${field}`);
  }
  return value;
}

function nonNegativeInt(value: unknown, field: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 2147483647
  ) {
    reject(`invalid ${field}`);
  }
  return value;
}

function positiveMoney(value: unknown, field: string): bigint {
  if (typeof value !== 'string') {
    reject(`invalid ${field}`);
  }
  const minor = exactAuctionMoney(value);
  if (minor <= 0n) {
    reject(`non-positive ${field}`);
  }
  return minor;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    reject(`invalid ${field}`);
  }
  return value;
}

function requireHexDigest(value: unknown, field: string): string {
  const str = nonEmptyText(value, field);
  if (!/^[0-9a-f]{64}$/.test(str)) {
    reject(`invalid ${field}`);
  }
  return str;
}

function verifyDecisionConfigDigest(
  auctionId: string,
  draftRevision: number,
  draftDigest: string,
  settings: unknown,
  storedDigest: string,
): void {
  const expected = createHash('sha256')
    .update(canonicalSnapshotJson({
      domain: 'cricket:retention-settings:v1',
      auctionId,
      draftRevision,
      draftDigest,
      value: settings,
    }))
    .digest('hex');

  if (expected !== storedDigest) {
    reject('decision configuration digest mismatch');
  }
}

/**
 * Approved product rule: Fully Customised auctions have NO overseas-player
 * restriction. Reject any rule set attempting to impose one.
 */
export function assertFullyCustomisedRulesHaveNoOverseasLimit(
  rules: Pick<SharedAuctionRules, 'maximumOverseasPlayers'>,
): void {
  if (!rules || rules.maximumOverseasPlayers !== null) {
    reject('Fully Customised auctions must not impose an overseas restriction');
  }
}

/**
 * Read-only, parent-locked loader for persisted authoritative rule facts
 * of a finalized Fully Customised retention auction.
 *
 * Reconciles `Auction`, `AuctionCustomRetentionDraft`,
 * `AuctionCustomRetentionFinalizationProvenance`, optional digest-verified
 * `AuctionCustomRetentionDecisionConfig`, and materialized `AuctionTeam`
 * rows. Never accepts live request overrides and never invents missing
 * values for legacy finalized auctions.
 */
export async function loadFullyCustomisedPersistedRuleFacts(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<FullyCustomisedPersistedRuleFacts> {
  const rows = await tx.$queryRaw<Array<{
    auctionId: string;
    mode: string;
    format: string | null;
    rulebookId: string | null;
    leagueRulesId: string | null;
    datasetId: string | null;
    queueMode: string | null;
    bidIncrements: unknown;
    configurationLockedAt: Date | null;
    draftRevision: number;
    draftDigest: string;
    draftPayload: unknown;
    provenancePayload: unknown;
    decisionSettings?: unknown;
    decisionConfigDigest?: string | null;
    liveTeams: unknown;
  }>>`
    SELECT
      a.id::text AS "auctionId",
      a.mode::text AS "mode",
      a.format::text AS "format",
      a."rulebookId"::text AS "rulebookId",
      a."leagueRulesId"::text AS "leagueRulesId",
      a."datasetId"::text AS "datasetId",
      a."queueMode"::text AS "queueMode",
      a."bidIncrements" AS "bidIncrements",
      a."configurationLockedAt" AS "configurationLockedAt",
      p."draftRevision",
      p."draftDigest",
      d.payload AS "draftPayload",
      p.payload AS "provenancePayload",
      c.settings AS "decisionSettings",
      c."contentDigest" AS "decisionConfigDigest",
      (
        SELECT COALESCE(
          jsonb_agg(jsonb_build_object(
            'teamCode', t."teamCode",
            'ownerUserId', t."ownerUserId",
            'totalPurse', to_char(t."totalPurse", 'FM9999999990.00')
          )),
          '[]'::jsonb
        )
        FROM public."AuctionTeam" t
        WHERE t."auctionId" = a.id
      ) AS "liveTeams"
    FROM public."Auction" a
    JOIN public."AuctionCustomRetentionFinalizationProvenance" p
      ON p."auctionId" = a.id
    JOIN public."AuctionCustomRetentionDraft" d
      ON d."auctionId" = a.id
      AND d.revision = p."draftRevision"
      AND d."contentDigest" = p."draftDigest"
    LEFT JOIN public."AuctionCustomRetentionDecisionConfig" c
      ON c."auctionId" = a.id
      AND c."draftRevision" = p."draftRevision"
      AND c."draftDigest" = p."draftDigest"
    WHERE a.id = ${auctionId}::uuid
    FOR UPDATE OF a
  `;

  if (rows.length !== 1) {
    reject('missing finalized auction provenance');
  }

  const row = rows[0]!;

  if (
    row.auctionId !== auctionId ||
    row.mode !== 'CUSTOM' ||
    row.format !== 'CUSTOM_RETENTION' ||
    row.rulebookId !== null ||
    row.leagueRulesId !== null ||
    row.datasetId !== null ||
    row.configurationLockedAt === null
  ) {
    reject('incompatible auction metadata');
  }

  if (row.bidIncrements !== null && row.bidIncrements !== undefined) {
    reject('unexpected mutable Auction.bidIncrements on CUSTOM_RETENTION auction');
  }

  const draftRevision = nonNegativeInt(row.draftRevision, 'draftRevision');
  if (draftRevision < 1) {
    reject('draftRevision must be >= 1');
  }

  const draftDigest = requireHexDigest(row.draftDigest, 'draftDigest');

  const draft = asObject(row.draftPayload, 'draft payload');
  const provenance = asObject(row.provenancePayload, 'provenance payload');

  if (
    draft.auctionId !== auctionId ||
    draft.mode !== 'CUSTOM' ||
    draft.format !== 'CUSTOM_RETENTION' ||
    provenance.schemaVersion !== 1 ||
    provenance.auctionId !== auctionId ||
    provenance.draftRevision !== draftRevision ||
    provenance.draftDigest !== draftDigest
  ) {
    reject('draft or provenance identity mismatch');
  }

  const currency = nonEmptyText(provenance.currency, 'provenance currency');
  if (currency !== nonEmptyText(draft.currency, 'draft currency')) {
    reject('currency mismatch between draft and provenance');
  }

  const draftPurse = positiveMoney(draft.teamPurse, 'draft teamPurse');

  const maximumSquadSize = nonNegativeInt(
    provenance.maximumSquadSize,
    'maximumSquadSize',
  );
  if (maximumSquadSize < 1) {
    reject('maximumSquadSize must be >= 1');
  }

  const maximumRetentionSlots = nonNegativeInt(
    provenance.maximumRetentionSlots,
    'maximumRetentionSlots',
  );
  if (maximumRetentionSlots > maximumSquadSize) {
    reject('maximumRetentionSlots exceeds maximumSquadSize');
  }

  const minimumRetentionPrice = positiveMoney(
    provenance.minimumRetentionPrice,
    'minimumRetentionPrice',
  );

  const rtmEnabled = requireBoolean(provenance.rtmEnabled, 'rtmEnabled');

  if (
    provenance.queueMode !== 'ALL_PLAYERS' &&
    provenance.queueMode !== 'SET_WISE'
  ) {
    reject('invalid provenance queueMode');
  }

  if (row.queueMode !== provenance.queueMode) {
    reject('queueMode mismatch between auction and provenance');
  }

  if (
    Object.prototype.hasOwnProperty.call(provenance, 'maximumOverseasPlayers') &&
    provenance.maximumOverseasPlayers !== null
  ) {
    reject('Fully Customised provenance must not declare an overseas restriction');
  }

  const provenanceTeams = asArray(provenance.teams, 'provenance teams');
  const liveTeams = asArray(row.liveTeams, 'live teams');

  if (
    provenanceTeams.length < 2 ||
    liveTeams.length !== provenanceTeams.length
  ) {
    reject('participating team count mismatch');
  }

  const liveByCode = new Map<string, Row>();
  for (const team of liveTeams) {
    const code = nonEmptyText(team.teamCode, 'live teamCode');
    if (liveByCode.has(code)) {
      reject('duplicate live teamCode');
    }
    liveByCode.set(code, team);
  }

  for (const team of provenanceTeams) {
    const code = nonEmptyText(team.teamCode, 'provenance teamCode');
    const ownerUserId = nonEmptyText(team.ownerUserId, 'provenance ownerUserId');
    const provenancePurse = positiveMoney(team.totalPurse, 'provenance totalPurse');

    if (provenancePurse !== draftPurse) {
      reject('team purse differs from draft teamPurse');
    }

    const live = liveByCode.get(code);
    if (!live) {
      reject('missing materialized participating team');
    }

    const liveOwner = nonEmptyText(live.ownerUserId, 'live ownerUserId');
    const livePurse = positiveMoney(live.totalPurse, 'live totalPurse');
    if (
      liveOwner !== ownerUserId ||
      livePurse !== draftPurse
    ) {
      reject('live team owner or purse mismatch');
    }
  }

  const hasMinSquad = Object.prototype.hasOwnProperty.call(provenance, 'minimumSquadSize');
  const hasBidIncrements = Object.prototype.hasOwnProperty.call(provenance, 'bidIncrements');

  if (hasMinSquad !== hasBidIncrements) {
    reject('incomplete persisted live rules in provenance');
  }

  let minimumSquadSize: number | null = null;
  let bidIncrements: CustomRetentionBidIncrements | null = null;
  let missingPersistedFields: readonly FullyCustomisedMissingRuleField[] = Object.freeze([
    'minimumSquadSize',
    'bidIncrements',
  ] as const);

  if (hasMinSquad && hasBidIncrements) {
    if (
      Object.prototype.hasOwnProperty.call(provenance, 'liveRulesVersion') &&
      provenance.liveRulesVersion !== 1
    ) {
      reject('unsupported liveRulesVersion');
    }

    const validated = validateCustomRetentionLiveRuleSettings({
      minimumSquadSize: provenance.minimumSquadSize,
      maximumSquadSize,
      maximumOverseasPlayers: provenance.maximumOverseasPlayers ?? null,
      bidIncrements: provenance.bidIncrements,
    });

    if (row.decisionSettings !== undefined && row.decisionSettings !== null) {
      if (typeof row.decisionConfigDigest !== 'string') {
        reject('missing decision configuration digest');
      }

      verifyDecisionConfigDigest(
        auctionId,
        draftRevision,
        draftDigest,
        row.decisionSettings,
        row.decisionConfigDigest,
      );

      const settings = asObject(row.decisionSettings, 'decision settings');
      if (
        settings.minimumSquadSize !== validated.minimumSquadSize ||
        settings.maximumSquadSize !== maximumSquadSize ||
        settings.maximumRetentionSlots !== maximumRetentionSlots ||
        settings.minimumRetentionPrice !== provenance.minimumRetentionPrice ||
        settings.rtmEnabled !== rtmEnabled ||
        settings.queueMode !== provenance.queueMode ||
        canonicalSnapshotJson(settings.bidIncrements) !==
          canonicalSnapshotJson(validated.bidIncrements)
      ) {
        reject('live rules mismatch between decision config and provenance');
      }
    }

    minimumSquadSize = validated.minimumSquadSize;
    bidIncrements = validated.bidIncrements;
    missingPersistedFields = Object.freeze([]);
  }

  return Object.freeze({
    auctionId,
    draftRevision,
    draftDigest,
    currency,
    teamPurse: draftPurse,
    minimumSquadSize,
    maximumSquadSize,
    maximumOverseasPlayers: null,
    maximumRetentionSlots,
    minimumRetentionPrice,
    rtmEnabled,
    queueMode: provenance.queueMode,
    bidIncrements,
    missingPersistedFields,
  });
}

/**
 * Authoritative live-rule resolver for Fully Customised auctions.
 *
 * - Verifies all persisted authoritative facts across `Auction`, `Draft`,
 *   `DecisionConfig`, `FinalizationProvenance`, and `AuctionTeam`.
 * - Fails closed with `FullyCustomisedLiveRulesUnavailableError` for legacy
 *   finalized auctions missing `minimumSquadSize` or `bidIncrements`.
 * - Returns normalized `SharedAuctionRules` (supporting both `FIXED` and
 *   `TIERED` increments with `maximumOverseasPlayers: null`) when complete.
 */
/**
 * Loads Custom Fresh Squad rules from its verified, permanently
 * bound draft. Call within the authorized auction transaction.
 * No retention defaults or official league rules are substituted.
 */
export async function resolveFullyCustomisedFreshSquadLiveRules(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<SharedAuctionRules> {
  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
  });

  if (
    !auction ||
    auction.mode !== 'CUSTOM' ||
    auction.format !== 'FRESH_SQUAD' ||
    auction.configurationLockedAt === null ||
    auction.rulebookId !== null ||
    auction.datasetId !== null ||
    auction.leagueRulesId !== null
  ) {
    throw new ConflictException(
      'Custom Fresh Squad live rules unavailable.',
    );
  }

  const draft = await loadVerifiedCustomFreshQueueDraft(
    tx,
    auctionId,
  );

  const teams = await tx.auctionTeam.findMany({
    where: { auctionId },
  });

  const selected = auction.selectedTeams;

  if (
    !Array.isArray(selected) ||
    teams.length < 2 ||
    selected.length !== teams.length ||
    new Set(selected).size !== teams.length ||
    new Set(teams.map(team => team.teamCode)).size !== teams.length ||
    teams.some(team =>
      !selected.includes(team.teamCode) ||
      !team.ownerUserId ||
      team.totalPurse.toFixed(2) !== draft.teamPurse ||
      team.remainingPurse.lessThan(0) ||
      team.remainingPurse.greaterThan(team.totalPurse) ||
      !team.retentionDeduction.equals(0) ||
      !team.retentionPurseAdjustment.equals(0) ||
      team.retentionInitializedAt !== null
    )
  ) {
    throw new ConflictException(
      'Custom Fresh Squad team or purse binding is inconsistent.',
    );
  }

  return toSharedAuctionRulesForCustomRetention({
    currency: draft.currency,
    teamPurse: exactAuctionMoney(draft.teamPurse),
    minimumSquadSize: draft.minimumSquadSize,
    maximumSquadSize: draft.maximumSquadSize,
    bidIncrements: draft.bidIncrements,
  });
}

export async function resolveFullyCustomisedLiveRules(
  tx: Prisma.TransactionClient,
  auctionId: string,
): Promise<SharedAuctionRules> {
  const facts = await loadFullyCustomisedPersistedRuleFacts(tx, auctionId);

  if (
    facts.minimumSquadSize === null ||
    facts.bidIncrements === null ||
    facts.missingPersistedFields.length > 0
  ) {
    throw new FullyCustomisedLiveRulesUnavailableError(
      facts.missingPersistedFields,
    );
  }

  return toSharedAuctionRulesForCustomRetention({
    currency: facts.currency,
    teamPurse: facts.teamPurse,
    minimumSquadSize: facts.minimumSquadSize,
    maximumSquadSize: facts.maximumSquadSize,
    bidIncrements: facts.bidIncrements,
  });
}
