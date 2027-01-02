
import {
  assertBoundDraftOwnership,
} from './fully-customised-retention-ownership.js';

import {
  calculateFullyCustomisedRetentionFinance,
} from './fully-customised-retention-finance.js';

import {
  validateCustomRetentionLiveRuleSettings,
  type CustomRetentionBidIncrements,
} from './custom-retention-live-rules.policy.js';

import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import { createHash, randomUUID } from 'node:crypto';

import type {
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  isValidUserId,
} from '../auth/account/account-id.policy.js';

import {
  lockAndValidateAuctionActor,
  type LockedAuctionActor,
} from './auction-locked-session.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  canonicalSnapshotJson,
  matchesSnapshotDigest,
} from './auction-snapshot-digest.js';

import {
  prepareFullyCustomisedRetentionDraft,
  type FullyCustomisedRetentionDraftInput,
} from './fully-customised-retention-draft.js';

type Tx = Prisma.TransactionClient;
type Client = Pick<PrismaClient, '$transaction'>;

export type CustomRetentionConfiguration =
  Omit<FullyCustomisedRetentionDraftInput, 'auctionId'>;

type Plan = ReturnType<
  typeof prepareFullyCustomisedRetentionDraft
>;

function payloadFromPlan(plan: Plan) {
  return {
    auctionId: plan.auctionId,
    mode: plan.mode,
    format: plan.format,
    currency: plan.currency,
    teamPurse: plan.teamPurse,
    teams: plan.teams.map(team => ({
      teamCode: team.teamCode,
      teamName: team.teamName,
      logoUrl: team.logoUrl ?? null,
      teamPurse: team.teamPurse,
    })),
    previousPlayers: plan.previousPlayers,
  };
}

type Payload = ReturnType<typeof payloadFromPlan>;

interface StoredRow {
  auctionId: string;
  schemaVersion: number;
  revision: number;
  payload: unknown;
  contentDigest: string;
}

function denied(): never {
  throw new ForbiddenException(
    'Custom retention draft permission denied.',
  );
}

function conflict(): never {
  throw new ConflictException(
    'Custom retention draft unavailable, locked or inconsistent.',
  );
}

function assertFresh(
  authenticated: AuthenticatedSession,
  actor: LockedAuctionActor,
): void {
  const now = Date.now();

  if (
    actor.userId !== authenticated.identity.userId ||
    actor.sessionId !== authenticated.identity.sessionId ||
    actor.emailVerified !== true ||
    !Number.isSafeInteger(actor.sessionExpiresAt) ||
    actor.sessionExpiresAt <= now ||
    !Number.isSafeInteger(authenticated.identity.expiresAt) ||
    authenticated.identity.expiresAt <= Math.floor(now / 1000)
  ) {
    denied();
  }
}

function contentDigest(
  auctionId: string,
  revision: number,
  payload: unknown,
): string {
  return createHash('sha256')
    .update(canonicalSnapshotJson({
      domain: 'cricket-auction:custom-retention-draft:v1',
      schemaVersion: 1,
      auctionId,
      revision,
      payload,
    }))
    .digest('hex');
}

function verifyStored(row: StoredRow, auctionId: string) {
  const payload = row.payload;

  if (
    row.auctionId !== auctionId ||
    row.schemaVersion !== 1 ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1 ||
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    conflict();
  }

  const data = payload as Record<string, unknown>;

  if (
    data.auctionId !== auctionId ||
    data.mode !== 'CUSTOM' ||
    data.format !== 'CUSTOM_RETENTION' ||
    !Array.isArray(data.teams) ||
    !Array.isArray(data.previousPlayers) ||
    !matchesSnapshotDigest(
      row.contentDigest,
      contentDigest(auctionId, row.revision, payload),
    )
  ) {
    conflict();
  }

  return {
    auctionId,
    revision: row.revision,
    contentDigest: row.contentDigest,
    payload: payload as Payload,
  };
}

async function requireWritable(
  tx: Tx,
  auctionId: string,
  actor: LockedAuctionActor,
): Promise<void> {
  const auction = await tx.auction.findUnique({
    where: { id: auctionId },
    select: {
      id: true,
      hostUserId: true,
      mode: true,
      format: true,
      status: true,
      phase: true,
      leagueId: true,
      season: true,
      leagueRulesId: true,
      rulebookId: true,
      datasetId: true,
      configurationLockedAt: true,
      queueFinalizedAt: true,
    },
  });

  if (!auction || auction.hostUserId !== actor.userId) {
    denied();
  }

  if (
    auction.id !== auctionId ||
    auction.mode !== 'CUSTOM' ||
    auction.format !== 'CUSTOM_RETENTION' ||
    auction.status !== 'DRAFT' ||
    auction.phase !== 'IDLE' ||
    auction.leagueId !== null ||
    auction.season !== null ||
    auction.leagueRulesId !== null ||
    auction.rulebookId !== null ||
    auction.datasetId !== null ||
    auction.configurationLockedAt !== null ||
    auction.queueFinalizedAt !== null
  ) {
    conflict();
  }

  const where = { auctionId };

  if (
    await tx.auctionTeam.count({ where }) !== 0 ||
    await tx.auctionPlayer.count({ where }) !== 0 ||
    await tx.bid.count({ where }) !== 0 ||
    await tx.auctionRetainedPlayer.count({ where }) !== 0 ||
    await tx.auctionPlayerAllocation.count({ where }) !== 0
  ) {
    conflict();
  }
}

async function readStored(
  tx: Tx,
  auctionId: string,
): Promise<StoredRow | null> {
  const rows = await tx.$queryRaw<StoredRow[]>`
    SELECT "auctionId", "schemaVersion", "revision",
           "payload", "contentDigest"
    FROM public."AuctionCustomRetentionDraft"
    WHERE "auctionId" = ${auctionId}::uuid
    FOR UPDATE
  `;

  if (rows.length > 1) conflict();

  return rows[0] ?? null;
}

async function writeStored(
  tx: Tx,
  auctionId: string,
  expectedRevision: number,
  payload: Payload,
) {
  const current = await readStored(tx, auctionId);

  if (current) {
    verifyStored(current, auctionId);
  }

  if ((current?.revision ?? 0) !== expectedRevision) {
    conflict();
  }

  const revision = expectedRevision + 1;
  const hash = contentDigest(auctionId, revision, payload);
  const json = canonicalSnapshotJson(payload);

  const rows = current
    ? await tx.$queryRaw<StoredRow[]>`
        UPDATE public."AuctionCustomRetentionDraft"
        SET "revision" = ${revision},
            "payload" = ${json}::jsonb,
            "contentDigest" = ${hash},
            "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        WHERE "auctionId" = ${auctionId}::uuid
          AND "revision" = ${expectedRevision}
        RETURNING "auctionId", "schemaVersion", "revision",
                  "payload", "contentDigest"
      `
    : await tx.$queryRaw<StoredRow[]>`
        INSERT INTO public."AuctionCustomRetentionDraft" (
          "auctionId", "schemaVersion", "revision",
          "payload", "contentDigest", "createdAt", "updatedAt"
        )
        VALUES (
          ${auctionId}::uuid, 1, 1,
          ${json}::jsonb, ${hash},
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        )
        RETURNING "auctionId", "schemaVersion", "revision",
                  "payload", "contentDigest"
      `;

  const row = rows[0];

  if (
    rows.length !== 1 ||
    !row ||
    row.revision !== revision
  ) {
    conflict();
  }

  return verifyStored(row, auctionId);
}

const transactionOptions = {
  isolationLevel: 'ReadCommitted',
  maxWait: 5000,
  timeout: 15000,
} as const;

/**
 * Internal service only.
 * Authentication evidence must originate from the existing
 * authenticated session service, never the request body.
 */
export async function createAuthorizedCustomRetentionDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  name: string,
  visibility: 'PRIVATE' | 'PUBLIC',
  configuration: CustomRetentionConfiguration,
) {
  if (typeof name !== 'string') conflict();

  const trimmed = name.trim();

  if (
    trimmed.length < 3 ||
    trimmed.length > 40 ||
    !['PRIVATE', 'PUBLIC'].includes(visibility)
  ) {
    conflict();
  }

  const auctionId = randomUUID();

  const plan = prepareFullyCustomisedRetentionDraft({
    ...configuration,
    auctionId,
  });

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await lockAndValidateAuctionActor(
      tx, authenticated,
    );

    assertFresh(authenticated, actor);

    const auction = await tx.auction.create({
      data: {
        id: auctionId,
        name: trimmed,
        mode: 'CUSTOM',
        format: 'CUSTOM_RETENTION',
        status: 'DRAFT',
        phase: 'IDLE',
        visibility,
        hostUserId: actor.userId,
      },
      select: { id: true },
    });

    if (auction.id !== auctionId) conflict();

    const saved = await writeStored(
      tx, auctionId, 0, payloadFromPlan(plan),
    );

    assertFresh(authenticated, actor);

    return saved;
  }, transactionOptions);
}

export async function saveAuthorizedCustomRetentionDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  expectedRevision: number,
  configuration: CustomRetentionConfiguration,
) {
  if (
    !isValidUserId(auctionId) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    expectedRevision >= 2147483647
  ) {
    conflict();
  }

  const id = auctionId.toLowerCase();

  const plan = prepareFullyCustomisedRetentionDraft({
    ...configuration,
    auctionId: id,
  });

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated, {
        auctionId: id,
        permission: 'CONFIGURE',
      },
    );

    if (actor.auctionId !== id) denied();

    await requireWritable(tx, id, actor);

    assertFresh(authenticated, actor);

    const saved = await writeStored(
      tx, id, expectedRevision, payloadFromPlan(plan),
    );

    assertFresh(authenticated, actor);

    return saved;
  }, transactionOptions);
}

export async function loadAuthorizedCustomRetentionDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated, {
        auctionId: id,
        permission: 'CONFIGURE',
      },
    );

    if (actor.auctionId !== id) denied();

    await requireWritable(tx, id, actor);

    assertFresh(authenticated, actor);

    const row = await readStored(tx, id);
    const result = row ? verifyStored(row, id) : null;

    assertFresh(authenticated, actor);

    return result;
  }, transactionOptions);
}

export interface FinalizedCustomRetentionSelections {
  readonly auctionId: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly maximumSquadSize: number;
  readonly maximumRetentionSlots: number;
  readonly minimumRetentionPrice: string;
  readonly rtmEnabled: boolean;
  readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
  readonly removedTeamCodes: readonly string[];
  readonly minimumSquadSize?: number;
  readonly bidIncrements?: CustomRetentionBidIncrements;
  readonly teams: readonly {
    readonly teamCode: string;
    readonly ownerUserId: string;
    readonly revision: number;
    readonly finalized: true;
    readonly selections: readonly {
      readonly playerKey: string;
      readonly retentionPrice: string;
    }[];
  }[];
}

export interface CustomRetentionFinalizationSelectionSource {
  loadFinalized(
    tx: Tx,
    binding: Readonly<{
      auctionId: string;
      draftRevision: number;
      draftDigest: string;
    }>,
  ): Promise<FinalizedCustomRetentionSelections | null>;
}

export function buildBoundCustomRetentionFinalization(
  stored: StoredRow,
  auctionId: string,
  decisions: FinalizedCustomRetentionSelections,
) {
  const current = verifyStored(stored, auctionId);

  if (
    !decisions ||
    decisions.auctionId !== auctionId ||
    decisions.draftRevision !== current.revision ||
    decisions.draftDigest !== current.contentDigest ||
    typeof decisions.rtmEnabled !== 'boolean' ||
    !['ALL_PLAYERS', 'SET_WISE'].includes(decisions.queueMode) ||
    !Array.isArray(decisions.teams) ||
    !Array.isArray(decisions.removedTeamCodes)
  ) {
    conflict();
  }

  // Recover the exact validated draft, without accepting
  // caller-supplied player identities or financial inventory.
  const draft = prepareFullyCustomisedRetentionDraft({
    auctionId,
    currency: current.payload.currency,
    teamPurse: current.payload.teamPurse,
    teams: current.payload.teams.map(team => ({
      teamCode: team.teamCode,
      teamName: team.teamName,
      logoUrl: team.logoUrl,
    })),
    previousPlayers: current.payload.previousPlayers.map(player => {
      const {
        sourcePlayerId,
        previousTeamCode: _previousTeamCode,
        draftPlayerKey: _draftPlayerKey,
        ...details
      } = player;

      return {
        ...details,
        playerId: sourcePlayerId,
      };
    }),
  });

  if (
    canonicalSnapshotJson(payloadFromPlan(draft))
    !== canonicalSnapshotJson(current.payload)
  ) {
    conflict();
  }

  const configured = new Set(
    draft.teams.map(team => team.teamCode),
  );

  const removed = new Set<string>();

  for (const code of decisions.removedTeamCodes) {
    if (
      typeof code !== 'string' ||
      !configured.has(code) ||
      removed.has(code)
    ) {
      conflict();
    }
    removed.add(code);
  }

  const participating = new Set<string>();

  const ownerTeams: {
    teamCode: string;
    ownerUserId: string;
    revision: number;
  }[] = [];

  const retentions: {
    playerKey: string;
    teamCode: string;
    retentionPrice: string;
  }[] = [];

  for (const decision of decisions.teams) {
    if (
      !decision ||
      !configured.has(decision.teamCode) ||
      participating.has(decision.teamCode) ||
      removed.has(decision.teamCode) ||
      decision.finalized !== true ||
      !Number.isSafeInteger(decision.revision) ||
      decision.revision <= 0 ||
      typeof decision.ownerUserId !== 'string' ||
      !isValidUserId(decision.ownerUserId) ||
      decision.ownerUserId !== decision.ownerUserId.toLowerCase() ||
      !Array.isArray(decision.selections)
    ) {
      conflict();
    }

    participating.add(decision.teamCode);

    ownerTeams.push(Object.freeze({
      teamCode: decision.teamCode,
      ownerUserId: decision.ownerUserId,
      revision: decision.revision,
    }));

    for (const selection of decision.selections) {
      if (
        !selection ||
        typeof selection.playerKey !== 'string' ||
        typeof selection.retentionPrice !== 'string'
      ) {
        conflict();
      }

      retentions.push({
        playerKey: selection.playerKey,
        teamCode: decision.teamCode,
        retentionPrice: selection.retentionPrice,
      });
    }
  }

  if (
    participating.size < 2 ||
    participating.size + removed.size !== configured.size
  ) {
    conflict();
  }

  const finance = calculateFullyCustomisedRetentionFinance({
    draft,
    participatingTeamCodes: [...participating],
    maximumSquadSize: decisions.maximumSquadSize,
    maximumRetentionSlots: decisions.maximumRetentionSlots,
    minimumRetentionPrice: decisions.minimumRetentionPrice,
    rtmEnabled: decisions.rtmEnabled,
    retentions,
  });

  const hasMinimumSquad = decisions.minimumSquadSize !== undefined;
  const hasBidIncrements = decisions.bidIncrements !== undefined;

  if (hasMinimumSquad !== hasBidIncrements) {
    conflict();
  }

  let liveRules: Readonly<{
    minimumSquadSize: number;
    bidIncrements: CustomRetentionBidIncrements;
    maximumOverseasPlayers: null;
  }> | null = null;

  if (hasMinimumSquad && hasBidIncrements) {
    try {
      const validated = validateCustomRetentionLiveRuleSettings({
        minimumSquadSize: decisions.minimumSquadSize,
        maximumSquadSize: decisions.maximumSquadSize,
        maximumOverseasPlayers: null,
        bidIncrements: decisions.bidIncrements,
      });
      liveRules = Object.freeze({
        minimumSquadSize: validated.minimumSquadSize,
        bidIncrements: validated.bidIncrements,
        maximumOverseasPlayers: null,
      });
    } catch {
      conflict();
    }
  }

  return Object.freeze({
    auctionId,
    draftRevision: current.revision,
    draftDigest: current.contentDigest,
    queueMode: decisions.queueMode,
    maximumSquadSize: decisions.maximumSquadSize,
    maximumRetentionSlots: decisions.maximumRetentionSlots,
    rtmEnabled: decisions.rtmEnabled,
    ...(liveRules === null
      ? {}
      : {
          minimumSquadSize: liveRules.minimumSquadSize,
          bidIncrements: liveRules.bidIncrements,
          maximumOverseasPlayers: null as null,
        }),
    draft,
    ownerTeams: Object.freeze(ownerTeams),
    finance,
  });
}

/**
 * Internal preparation within the existing secured transaction.
 * The selection provider must be server-controlled.
 * No inventory creation, lock transition or activation is performed.
 */
export async function prepareAuthorizedCustomRetentionFinalization(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  selectionSource: CustomRetentionFinalizationSelectionSource,
) {
  return withAuthorizedCustomRetentionFinalization(
    prisma, authenticated, auctionId, selectionSource,
    async (_tx, plan) => plan,
  );
}

/**
 * Internal server-side transaction boundary.
 * The callback runs only after the existing session, draft,
 * finance and authoritative ownership checks have succeeded.
 * Never expose this callback through a public request.
 */
export async function withAuthorizedCustomRetentionFinalization<T>(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  selectionSource: CustomRetentionFinalizationSelectionSource,
  work: (
    tx: Tx,
    plan: ReturnType<typeof buildBoundCustomRetentionFinalization>,
  ) => Promise<T>,
): Promise<T> {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      { auctionId: id, permission: 'INITIALIZE' },
    );

    if (
      actor.auctionId !== id ||
      actor.permission !== 'INITIALIZE'
    ) {
      denied();
    }

    await requireWritable(tx, id, actor);
    assertFresh(authenticated, actor);

    const stored = await readStored(tx, id);

    if (
      !stored ||
      !selectionSource ||
      typeof selectionSource.loadFinalized !== 'function'
    ) {
      conflict();
    }

    const verifiedDraft = verifyStored(stored, id);

    const binding = Object.freeze({
      auctionId: id,
      draftRevision: verifiedDraft.revision,
      draftDigest: verifiedDraft.contentDigest,
    });

    const decisions = await selectionSource.loadFinalized(tx, binding);

    assertFresh(authenticated, actor);

    if (!decisions) conflict();

    const plan = buildBoundCustomRetentionFinalization(
      stored,
      id,
      decisions,
    );


    const authoritativeRows = await tx.$queryRaw<Array<{
      teamCode: string;
      ownerUserId: string;
      consumedAt: Date | null;
      revokedAt: Date | null;
    }>>`
      SELECT
        o."teamCode",
        o."ownerUserId",
        i."consumedAt",
        i."revokedAt"
      FROM "AuctionCustomRetentionOwnership" o
      JOIN "AuctionCustomRetentionOwnerInvitation" i
        ON i."id" = o."invitationId"
      WHERE o."auctionId" = ${id}::uuid
      ORDER BY o."teamCode"
    `;

    const configuredCodes = verifiedDraft.payload.teams.map(
      team => team.teamCode
    );

    const authoritativeOwners = new Map<string, string>();

    for (const row of authoritativeRows) {
      if (
        !row.consumedAt ||
        row.revokedAt !== null ||
        !configuredCodes.includes(row.teamCode) ||
        authoritativeOwners.has(row.teamCode)
      ) conflict();

      authoritativeOwners.set(
        row.teamCode, row.ownerUserId
      );
    }

    assertBoundDraftOwnership(
      configuredCodes,
      configuredCodes.map(teamCode => ({
        teamCode,
        ownerUserId:
          authoritativeOwners.get(teamCode) ?? null,
      })),
      plan.ownerTeams,
      decisions.removedTeamCodes,
    );

    const ownerIds = [
      ...new Set(plan.ownerTeams.map(team => team.ownerUserId)),
    ];

    const owners = await tx.user.findMany({
      where: { id: { in: ownerIds } },
      select: { id: true, emailVerifiedAt: true },
    });

    if (
      owners.length !== ownerIds.length ||
      owners.some(owner =>
        !owner.emailVerifiedAt ||
        owner.emailVerifiedAt.getTime() > Date.now()
      )
    ) {
      conflict();
    }

    assertFresh(authenticated, actor);

    const result = await work(tx, plan);
    assertFresh(authenticated, actor);
    return result;
  }, transactionOptions);
}


export interface CustomRetentionOwnerInvitationInput {
  readonly teamCode: string;
  readonly recipientId: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
}

export async function createCustomRetentionOwnerInvitation(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  input: CustomRetentionOwnerInvitationInput,
) {
  if (
    !isValidUserId(auctionId) ||
    !input ||
    !isValidUserId(input.recipientId) ||
    typeof input.teamCode !== 'string' ||
    !Number.isSafeInteger(input.draftRevision) ||
    input.draftRevision < 1 ||
    typeof input.draftDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(input.draftDigest)
  ) denied();

  const id = auctionId.toLowerCase();
  const recipientId = input.recipientId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated,
      { auctionId: id, permission: 'INITIALIZE' },
    );

    if (
      actor.auctionId !== id ||
      actor.permission !== 'INITIALIZE'
    ) denied();

    await requireWritable(tx, id, actor);
    assertFresh(authenticated, actor);

    const stored = await readStored(tx, id);
    if (!stored) conflict();

    const draft = verifyStored(stored, id);

    if (
      draft.revision !== input.draftRevision ||
      draft.contentDigest !== input.draftDigest ||
      !draft.payload.teams.some(
        team => team.teamCode === input.teamCode
      )
    ) conflict();

    const recipient = await tx.user.findUnique({
      where: { id: recipientId },
      select: { id: true, emailVerifiedAt: true },
    });

    if (
      !recipient?.emailVerifiedAt ||
      recipient.emailVerifiedAt.getTime() > Date.now()
    ) conflict();

    const parent = await tx.auction.findUnique({
      where: { id },
      select: { hostUserId: true },
    });

    if (
      !parent?.hostUserId ||
      parent.hostUserId !== authenticated.identity.userId
    ) denied();

    assertFresh(authenticated, actor);


    await tx.$executeRaw`
      UPDATE "AuctionCustomRetentionOwnerInvitation"
      SET "revokedAt" =
        clock_timestamp() AT TIME ZONE 'UTC'
      WHERE "auctionId" = ${id}::uuid
        AND "teamCode" = ${input.teamCode}
        AND "revokedAt" IS NULL
        AND "consumedAt" IS NULL
        AND (
          "expiresAt" <=
            clock_timestamp() AT TIME ZONE 'UTC'
          OR "draftRevision" <> ${draft.revision}
          OR "draftDigest" <> ${draft.contentDigest}
        )
    `;

    const invitationId = (
      await import('node:crypto')
    ).randomUUID();

    const rows = await tx.$queryRaw<Array<{
      id: string;
      expiresAt: Date;
    }>>`
      INSERT INTO "AuctionCustomRetentionOwnerInvitation" (
        "id", "auctionId", "teamCode", "recipientId",
        "createdById", "draftRevision", "draftDigest",
        "expiresAt"
      ) VALUES (
        ${invitationId}::uuid,
        ${id}::uuid,
        ${input.teamCode},
        ${recipientId}::uuid,
        ${parent.hostUserId}::uuid,
        ${draft.revision},
        ${draft.contentDigest},
        (clock_timestamp() AT TIME ZONE 'UTC')
          + INTERVAL '15 minutes'
      )
      RETURNING "id", "expiresAt"
    `;

    if (rows.length !== 1) conflict();

    assertFresh(authenticated, actor);
    return rows[0]!;
  }, transactionOptions);
}

export async function revokeCustomRetentionOwnerInvitation(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  invitationId: string,
) {
  if (
    !isValidUserId(auctionId) ||
    !isValidUserId(invitationId)
  ) denied();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated,
      { auctionId: id, permission: 'INITIALIZE' },
    );

    if (
      actor.auctionId !== id ||
      actor.permission !== 'INITIALIZE'
    ) denied();

    await requireWritable(tx, id, actor);
    assertFresh(authenticated, actor);

    const parent = await tx.auction.findUnique({
      where: { id },
      select: { hostUserId: true },
    });

    if (
      !parent?.hostUserId ||
      parent.hostUserId !== authenticated.identity.userId
    ) denied();

    const affected = await tx.$executeRaw`
      UPDATE "AuctionCustomRetentionOwnerInvitation"
      SET "revokedAt" =
        clock_timestamp() AT TIME ZONE 'UTC'
      WHERE "id" = ${invitationId}::uuid
        AND "auctionId" = ${id}::uuid
        AND "createdById" = ${parent.hostUserId}::uuid
        AND "revokedAt" IS NULL
        AND "consumedAt" IS NULL
    `;

    if (affected !== 1) conflict();

    assertFresh(authenticated, actor);
    return { revoked: true as const };
  }, transactionOptions);
}


/**
 * Internal authenticated invitation acceptance.
 * Authentication evidence must originate from the
 * existing AuthenticatedSessionService.
 *
 * Lock order: User -> AuthSession -> Auction ->
 * Draft -> Invitation -> Ownership.
 *
 * Do not expose through a public endpoint until
 * the complete ownership lifecycle is verified.
 */
export async function acceptCustomRetentionOwnerInvitation(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  invitationId: string,
) {
  if (
    !isValidUserId(auctionId) ||
    !isValidUserId(invitationId)
  ) denied();

  const id = auctionId.toLowerCase();
  const inviteId = invitationId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await lockAndValidateAuctionActor(
      tx, authenticated,
    );

    assertFresh(authenticated, actor);

    const parentRows = await tx.$queryRaw<Array<{
      id: string;
      mode: string;
      format: string;
      status: string;
      phase: string;
      hostUserId: string | null;
      configurationLockedAt: Date | null;
      queueFinalizedAt: Date | null;
    }>>`
      SELECT
        "id",
        "mode"::text AS "mode",
        "format"::text AS "format",
        "status"::text AS "status",
        "phase"::text AS "phase",
        "hostUserId",
        "configurationLockedAt",
        "queueFinalizedAt"
      FROM "Auction"
      WHERE "id" = ${id}::uuid
      FOR UPDATE
    `;

    const parent = parentRows[0];

    if (
      parentRows.length !== 1 ||
      !parent ||
      parent.mode !== 'CUSTOM' ||
      parent.format !== 'CUSTOM_RETENTION' ||
      parent.status !== 'DRAFT' ||
      parent.phase !== 'IDLE' ||
      !parent.hostUserId ||
      parent.configurationLockedAt !== null ||
      parent.queueFinalizedAt !== null
    ) conflict();

    const stored = await readStored(tx, id);
    if (!stored) conflict();

    const draft = verifyStored(stored, id);

    const invitations = await tx.$queryRaw<Array<{
      id: string;
      teamCode: string;
      recipientId: string;
      createdById: string;
      draftRevision: number;
      draftDigest: string;
      revokedAt: Date | null;
      consumedAt: Date | null;
      expired: boolean;
    }>>`
      SELECT
        "id",
        "teamCode",
        "recipientId",
        "createdById",
        "draftRevision",
        "draftDigest",
        "revokedAt",
        "consumedAt",
        ("expiresAt" <= clock_timestamp()
          AT TIME ZONE 'UTC') AS "expired"
      FROM "AuctionCustomRetentionOwnerInvitation"
      WHERE "id" = ${inviteId}::uuid
        AND "auctionId" = ${id}::uuid
      FOR UPDATE
    `;

    const invitation = invitations[0];

    if (
      invitations.length !== 1 ||
      !invitation ||
      invitation.recipientId !== actor.userId
    ) denied();

    if (
      invitation.createdById !== parent.hostUserId ||
      invitation.revokedAt !== null ||
      invitation.consumedAt !== null ||
      invitation.expired ||
      invitation.draftRevision !== draft.revision ||
      invitation.draftDigest !== draft.contentDigest ||
      !draft.payload.teams.some(
        team => team.teamCode === invitation.teamCode
      )
    ) conflict();

    assertFresh(authenticated, actor);

    const ownership = await tx.$queryRaw<Array<{
      invitationId: string;
      auctionId: string;
      teamCode: string;
      ownerUserId: string;
      acceptedAt: Date;
    }>>`
      INSERT INTO "AuctionCustomRetentionOwnership" (
        "invitationId",
        "auctionId",
        "teamCode",
        "ownerUserId",
        "draftRevision",
        "draftDigest",
        "acceptedAt"
      ) VALUES (
        ${inviteId}::uuid,
        ${id}::uuid,
        ${invitation.teamCode},
        ${actor.userId}::uuid,
        ${draft.revision},
        ${draft.contentDigest},
        clock_timestamp() AT TIME ZONE 'UTC'
      )
      RETURNING
        "invitationId",
        "auctionId",
        "teamCode",
        "ownerUserId",
        "acceptedAt"
    `;

    if (ownership.length !== 1) conflict();

    const consumed = await tx.$executeRaw`
      UPDATE "AuctionCustomRetentionOwnerInvitation"
      SET "consumedAt" =
        clock_timestamp() AT TIME ZONE 'UTC'
      WHERE "id" = ${inviteId}::uuid
        AND "auctionId" = ${id}::uuid
        AND "recipientId" = ${actor.userId}::uuid
        AND "revokedAt" IS NULL
        AND "consumedAt" IS NULL
        AND "expiresAt" >
          clock_timestamp() AT TIME ZONE 'UTC'
    `;

    if (consumed !== 1) conflict();

    assertFresh(authenticated, actor);

    return ownership[0]!;
  }, transactionOptions);
}


type CustomFinalizationPlan =
  ReturnType<typeof buildBoundCustomRetentionFinalization>;

/**
 * Generates scoped inventory identities.
 * Upload IDs are provenance only, never global Player IDs.
 */
export function buildCustomRetentionFinalizationProvenance(
  plan: CustomFinalizationPlan,
) {
  const retained = new Map(
    plan.finance.teams.flatMap(team =>
      team.retainedPlayers.map(player => [
        player.playerKey,
        { teamCode: team.teamCode, ...player },
      ] as const),
    ),
  );

  const available = new Map(
    plan.finance.availablePreviousPlayers.map((player, index) => [
      player.playerKey,
      { ...player, queueOrder: index + 1 },
    ] as const),
  );

  const inventory = plan.draft.previousPlayers.map(source => {
    const r = retained.get(source.draftPlayerKey);
    const p = available.get(source.draftPlayerKey);

    if (Boolean(r) === Boolean(p)) conflict();

    return {
      playerId: randomUUID(),
      draftPlayerKey: source.draftPlayerKey,
      source,
      disposition: r ? 'RETAINED' : 'AUCTION_POOL',
      teamCode: r?.teamCode ?? null,
      salary: r?.salary ?? null,
      purseDeduction: r?.purseDeduction ?? null,
      queueOrder: p?.queueOrder ?? null,
      rtmEligibleFormerTeamCode:
        p?.rtmEligibleFormerTeamCode ?? null,
    };
  });

  if (
    retained.size + available.size !== inventory.length ||
    new Set(inventory.map(p => p.draftPlayerKey)).size
      !== inventory.length
  ) conflict();

  const teams = plan.finance.teams.map(team => {
    const owner = plan.ownerTeams.find(
      x => x.teamCode === team.teamCode,
    );
    const configured = plan.draft.teams.find(
      x => x.teamCode === team.teamCode,
    );

    if (!owner || !configured) conflict();

    return {
      teamCode: team.teamCode,
      teamName: configured.teamName,
      ownerUserId: owner.ownerUserId,
      totalPurse: team.totalPurse,
      retentionDeduction: team.retentionDeduction,
      remainingPurse: team.remainingPurse,
      retainedCount: team.retainedCount,
      rtmEntitlementIfFinalized:
        team.rtmEntitlementIfFinalized,
    };
  });

  const hasLiveRules =
    'minimumSquadSize' in plan &&
    plan.minimumSquadSize !== undefined &&
    'bidIncrements' in plan &&
    plan.bidIncrements !== undefined;

  return {
    // Keep schemaVersion = 1 for compatibility with the existing
    // PostgreSQL trigger `auction_validate_custom_finalization_provenance`.
    schemaVersion: 1,
    auctionId: plan.auctionId,
    draftRevision: plan.draftRevision,
    draftDigest: plan.draftDigest,
    currency: plan.finance.currency,
    minimumRetentionPrice: plan.finance.minimumRetentionPrice,
    maximumSquadSize: plan.maximumSquadSize,
    maximumRetentionSlots: plan.maximumRetentionSlots,
    rtmEnabled: plan.rtmEnabled,
    queueMode: plan.queueMode,
    ...(hasLiveRules
      ? {
          liveRulesVersion: 1,
          minimumSquadSize: plan.minimumSquadSize,
          maximumOverseasPlayers: null,
          bidIncrements: plan.bidIncrements,
        }
      : {}),
    teams,
    inventory,
  };
}

/**
 * Transaction-only persistence. A deferred database guard
 * rejects any commit without complete live materialization.
 */
export async function stageCustomRetentionFinalizationProvenance(
  tx: Tx,
  plan: CustomFinalizationPlan,
) {
  const payload = buildCustomRetentionFinalizationProvenance(plan);

  const inserted = await tx.$executeRaw`
    INSERT INTO public."AuctionCustomRetentionFinalizationProvenance"
      ("auctionId", "draftRevision", "draftDigest", "payload")
    VALUES (
      ${plan.auctionId}::uuid,
      ${plan.draftRevision},
      ${plan.draftDigest},
      ${JSON.stringify(payload)}::jsonb
    )
  `;

  if (inserted !== 1) conflict();

  return payload;
}


/**
 * Internal fully customised retention initialization.
 * All writes occur inside the existing authenticated,
 * auction-locked finalization transaction.
 */
export async function initializePersistentFullyCustomisedRetentionDraft(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  selectionSource: CustomRetentionFinalizationSelectionSource,
) {
  return withAuthorizedCustomRetentionFinalization(
    prisma, authenticated, auctionId, selectionSource,
    async (tx, plan) => {
      const payload = await stageCustomRetentionFinalizationProvenance(
        tx, plan,
      );

      const id = plan.auctionId;

      const locked = await tx.$executeRaw`
        UPDATE public."Auction" a
        SET "configurationLockedAt" = p."createdAt",
            "selectedTeams" = ${JSON.stringify(
              payload.teams.map(t => t.teamCode),
            )}::jsonb,
            "excludedPlayerIds" = '[]'::jsonb,
            "queueMode" = ${payload.queueMode}::"AuctionQueueMode",
            "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM public."AuctionCustomRetentionFinalizationProvenance" p
        WHERE a.id = ${id}::uuid
          AND p."auctionId" = a.id
          AND a."configurationLockedAt" IS NULL
          AND a."queueFinalizedAt" IS NULL
          AND a.mode = 'CUSTOM'
          AND a.format = 'CUSTOM_RETENTION'
          AND a.status = 'DRAFT'
          AND a.phase = 'IDLE'
      `;

      if (locked !== 1) conflict();

      const players = await tx.$executeRaw`
        INSERT INTO public."Player" (
          id, name, role, nationality, "photoUrl",
          "basePrice", "createdAt", "updatedAt"
        )
        SELECT
          (v->>'playerId')::uuid,
          v->'source'->>'name',
          (v->'source'->>'role')::"PlayerRole",
          COALESCE(NULLIF(v->'source'->>'nationality', ''), 'N/A'),
          NULLIF(v->'source'->>'photoUrl', ''),
          (v->'source'->>'basePrice')::numeric,
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM public."AuctionCustomRetentionFinalizationProvenance" p
        CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
        WHERE p."auctionId" = ${id}::uuid
      `;

      if (players !== payload.inventory.length) conflict();

      const teams = await tx.$executeRaw`
        INSERT INTO public."AuctionTeam" (
          id, "auctionId", "teamCode", "teamName", "ownerUserId",
          "totalPurse", "remainingPurse", "retentionDeduction",
          "retentionPurseAdjustment", "createdAt", "updatedAt"
        )
        SELECT
          gen_random_uuid(), p."auctionId",
          v->>'teamCode', v->>'teamName',
          (v->>'ownerUserId')::uuid,
          (v->>'totalPurse')::numeric,
          (v->>'totalPurse')::numeric,
          0, 0,
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM public."AuctionCustomRetentionFinalizationProvenance" p
        CROSS JOIN LATERAL jsonb_array_elements(p.payload->'teams') v
        WHERE p."auctionId" = ${id}::uuid
      `;

      if (teams !== payload.teams.length) conflict();

      const retained = await tx.$executeRaw`
        INSERT INTO public."AuctionRetainedPlayer" (
          id, "auctionId", "teamId", "playerId",
          salary, "purseDeduction", classification,
          "isOverseas", "retentionSlot", "createdAt"
        )
        SELECT
          gen_random_uuid(), p."auctionId", t.id,
          (v->>'playerId')::uuid,
          (v->>'salary')::numeric,
          (v->>'purseDeduction')::numeric,
          NULLIF(v->'source'->>'classification', '')::"PlayerClassification",
          COALESCE((v->'source'->>'isOverseas')::boolean, false),
          NULL,
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM public."AuctionCustomRetentionFinalizationProvenance" p
        CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
        JOIN public."AuctionTeam" t
          ON t."auctionId" = p."auctionId"
          AND t."teamCode" = v->>'teamCode'
        WHERE p."auctionId" = ${id}::uuid
          AND v->>'disposition' = 'RETAINED'
      `;

      if (retained !== payload.inventory.filter(
        p => p.disposition === 'RETAINED',
      ).length) conflict();

      const initialized = await tx.$executeRaw`
        UPDATE public."AuctionTeam" t
        SET "remainingPurse" = (v->>'remainingPurse')::numeric,
            "retentionDeduction" = (v->>'retentionDeduction')::numeric,
            "retentionInitializedAt" = a."configurationLockedAt",
            "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM public."AuctionCustomRetentionFinalizationProvenance" p
        JOIN public."Auction" a ON a.id = p."auctionId"
        CROSS JOIN LATERAL jsonb_array_elements(p.payload->'teams') v
        WHERE t."auctionId" = ${id}::uuid
          AND t."auctionId" = p."auctionId"
          AND t."teamCode" = v->>'teamCode'
          AND t."retentionInitializedAt" IS NULL
      `;

      if (initialized !== payload.teams.length) conflict();

      const pooled = await tx.$executeRaw`
        INSERT INTO public."AuctionPlayer" (
          id, "auctionId", "playerId", status,
          "queueOrder", "basePrice", "createdAt", "updatedAt"
        )
        SELECT
          gen_random_uuid(), p."auctionId",
          (v->>'playerId')::uuid,
          'QUEUED',
          (v->>'queueOrder')::integer,
          (v->'source'->>'basePrice')::numeric,
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
          CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM public."AuctionCustomRetentionFinalizationProvenance" p
        CROSS JOIN LATERAL jsonb_array_elements(p.payload->'inventory') v
        WHERE p."auctionId" = ${id}::uuid
          AND v->>'disposition' = 'AUCTION_POOL'
      `;

      if (retained + pooled !== players) conflict();

      // Execute the existing deferred allocation checks and
      // the provenance/materialization constraints before returning.
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;

      return payload;
    },
  );
}


type RetentionDecisionSettings = Pick<
  FinalizedCustomRetentionSelections,
  'maximumSquadSize' |
  'maximumRetentionSlots' |
  'minimumRetentionPrice' |
  'rtmEnabled' |
  'queueMode' |
  'removedTeamCodes' |
  'minimumSquadSize' |
  'bidIncrements'
>;

type RetentionDecisionSelection = {
  playerKey: string;
  retentionPrice: string;
};

type RetentionDecisionBinding = {
  draftRevision: number;
  draftDigest: string;
};

function decisionObject(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    conflict();
  }

  const row = value as Record<string, unknown>;

  if (
    Object.keys(row).length !== keys.length ||
    !keys.every(key => Object.hasOwn(row, key))
  ) conflict();

  return row;
}

function decisionBinding(
  row: Record<string, unknown>,
): RetentionDecisionBinding {
  if (
    typeof row.draftRevision !== 'number' ||
    !Number.isSafeInteger(row.draftRevision) ||
    row.draftRevision < 1 ||
    row.draftRevision > 2147483647 ||
    typeof row.draftDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(row.draftDigest)
  ) conflict();

  return {
    draftRevision: row.draftRevision,
    draftDigest: row.draftDigest,
  };
}

function decisionSettings(value: unknown): RetentionDecisionSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    conflict();
  }

  const candidate = value as Record<string, unknown>;
  const baseKeys = [
    'maximumSquadSize',
    'maximumRetentionSlots',
    'minimumRetentionPrice',
    'rtmEnabled',
    'queueMode',
    'removedTeamCodes',
  ] as const;
  const extendedKeys = [
    ...baseKeys,
    'minimumSquadSize',
    'bidIncrements',
  ] as const;

  const keyCount = Object.keys(candidate).length;
  const isExtended = keyCount === extendedKeys.length;
  const isLegacy = keyCount === baseKeys.length;

  if (!isExtended && !isLegacy) conflict();

  const row = decisionObject(value, isExtended ? extendedKeys : baseKeys);

  if (
    typeof row.maximumSquadSize !== 'number' ||
    !Number.isSafeInteger(row.maximumSquadSize) ||
    typeof row.maximumRetentionSlots !== 'number' ||
    !Number.isSafeInteger(row.maximumRetentionSlots) ||
    typeof row.minimumRetentionPrice !== 'string' ||
    typeof row.rtmEnabled !== 'boolean' ||
    (row.queueMode !== 'ALL_PLAYERS' && row.queueMode !== 'SET_WISE') ||
    !Array.isArray(row.removedTeamCodes) ||
    !row.removedTeamCodes.every(
      code => typeof code === 'string' && code.length > 0
    )
  ) conflict();

  const removed = row.removedTeamCodes as string[];

  if (new Set(removed).size !== removed.length) conflict();

  const base: RetentionDecisionSettings = {
    maximumSquadSize: row.maximumSquadSize,
    maximumRetentionSlots: row.maximumRetentionSlots,
    minimumRetentionPrice: row.minimumRetentionPrice,
    rtmEnabled: row.rtmEnabled,
    queueMode: row.queueMode,
    removedTeamCodes: [...removed].sort(),
  };

  if (!isExtended) {
    return base;
  }

  let liveRules: ReturnType<typeof validateCustomRetentionLiveRuleSettings>;
  try {
    liveRules = validateCustomRetentionLiveRuleSettings({
      minimumSquadSize: row.minimumSquadSize,
      maximumSquadSize: row.maximumSquadSize,
      maximumOverseasPlayers: null,
      bidIncrements: row.bidIncrements,
    });
  } catch {
    conflict();
  }

  return {
    ...base,
    minimumSquadSize: liveRules.minimumSquadSize,
    bidIncrements: liveRules.bidIncrements,
  };
}

function decisionSelections(
  value: unknown,
): RetentionDecisionSelection[] {
  if (!Array.isArray(value)) conflict();

  const selections = value.map(item => {
    const row = decisionObject(item, ['playerKey', 'retentionPrice']);

    if (
      typeof row.playerKey !== 'string' ||
      !/^[0-9a-f]{64}$/.test(row.playerKey) ||
      typeof row.retentionPrice !== 'string'
    ) conflict();

    return {
      playerKey: row.playerKey,
      retentionPrice: row.retentionPrice,
    };
  });

  if (
    new Set(selections.map(item => item.playerKey)).size
    !== selections.length
  ) conflict();

  return selections.sort((a, b) =>
    a.playerKey.localeCompare(b.playerKey)
  );
}

function decisionDigest(
  domain: string,
  auctionId: string,
  binding: RetentionDecisionBinding,
  value: unknown,
): string {
  return createHash('sha256').update(canonicalSnapshotJson({
    domain,
    auctionId,
    ...binding,
    value,
  })).digest('hex');
}

function ensureDecisionBinding(
  draft: ReturnType<typeof verifyStored>,
  binding: RetentionDecisionBinding,
): void {
  if (
    draft.revision !== binding.draftRevision ||
    draft.contentDigest !== binding.draftDigest
  ) conflict();
}

function validateDecisionFinance(
  draft: ReturnType<typeof verifyStored>,
  settings: RetentionDecisionSettings,
  retentions: ReadonlyArray<{
    teamCode: string;
    playerKey: string;
    retentionPrice: string;
  }>,
): void {
  const configured = draft.payload.teams.map(team => team.teamCode);

  if (
    settings.removedTeamCodes.some(code => !configured.includes(code))
  ) conflict();

  const participating = configured.filter(
    code => !settings.removedTeamCodes.includes(code)
  );

  try {
    calculateFullyCustomisedRetentionFinance({
      draft: draft.payload,
      participatingTeamCodes: participating,
      maximumSquadSize: settings.maximumSquadSize,
      maximumRetentionSlots: settings.maximumRetentionSlots,
      minimumRetentionPrice: settings.minimumRetentionPrice,
      rtmEnabled: settings.rtmEnabled,
      retentions,
    });
  } catch {
    conflict();
  }
}

async function loadDecisionConfig(
  tx: Tx,
  auctionId: string,
  binding: RetentionDecisionBinding,
): Promise<RetentionDecisionSettings | null> {
  const rows = await tx.$queryRaw<Array<{
    draftDigest: string;
    settings: unknown;
    contentDigest: string;
  }>>`
    SELECT "draftDigest", settings, "contentDigest"
    FROM public."AuctionCustomRetentionDecisionConfig"
    WHERE "auctionId" = ${auctionId}::uuid
      AND "draftRevision" = ${binding.draftRevision}
  `;

  if (rows.length === 0) return null;
  if (rows.length !== 1) conflict();

  const row = rows[0]!;
  const settings = decisionSettings(row.settings);
  if (
    settings.minimumSquadSize === undefined ||
    settings.bidIncrements === undefined
  ) {
    conflict();
  }

  if (
    row.draftDigest !== binding.draftDigest ||
    row.contentDigest !== decisionDigest(
      'cricket:retention-settings:v1',
      auctionId,
      binding,
      settings,
    )
  ) conflict();

  return settings;
}

/** Host-only configuration for one exact draft revision. */
export async function saveAuthorizedCustomRetentionDecisionConfig(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  input: unknown,
) {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();
  const row = decisionObject(input, [
    'draftRevision', 'draftDigest', 'settings',
  ]);

  const binding = decisionBinding(row);
  const settings = decisionSettings(row.settings);
  if (
    settings.minimumSquadSize === undefined ||
    settings.bidIncrements === undefined
  ) {
    conflict();
  }

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated, { auctionId: id, permission: 'CONFIGURE' },
    );

    await requireWritable(tx, id, actor);
    assertFresh(authenticated, actor);

    const stored = await readStored(tx, id);
    if (!stored) conflict();

    const draft = verifyStored(stored, id);

    ensureDecisionBinding(draft, binding);
    validateDecisionFinance(draft, settings, []);

    if (await loadDecisionConfig(tx, id, binding)) conflict();

    const digest = decisionDigest(
      'cricket:retention-settings:v1', id, binding, settings,
    );

    const inserted = await tx.$executeRaw`
      INSERT INTO public."AuctionCustomRetentionDecisionConfig"
      (
        "auctionId", "draftRevision", "draftDigest",
        settings, "contentDigest", "createdAt"
      )
      VALUES (
        ${id}::uuid,
        ${binding.draftRevision},
        ${binding.draftDigest},
        ${canonicalSnapshotJson(settings)}::jsonb,
        ${digest},
        clock_timestamp() AT TIME ZONE 'UTC'
      )
    `;

    if (inserted !== 1) conflict();

    assertFresh(authenticated, actor);

    return {
      auctionId: id,
      ...binding,
      settings,
      contentDigest: digest,
    };
  }, transactionOptions);
}

/** Accepted team owner only. No owner ID is accepted from requests. */
export async function finalizeAuthorizedCustomRetentionTeamDecision(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  input: unknown,
) {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();

  const row = decisionObject(input, [
    'draftRevision', 'draftDigest', 'teamCode', 'selections',
  ]);

  const binding = decisionBinding(row);

  if (typeof row.teamCode !== 'string' || !row.teamCode) conflict();

  const teamCode = row.teamCode;
  const selections = decisionSelections(row.selections);

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await lockAndValidateAuctionActor(tx, authenticated);

    assertFresh(authenticated, actor);

    const parents = await tx.$queryRaw<Array<{
      mode: string;
      format: string;
      status: string;
      phase: string;
      configurationLockedAt: Date | null;
      queueFinalizedAt: Date | null;
    }>>`
      SELECT mode::text, format::text, status::text, phase::text,
             "configurationLockedAt", "queueFinalizedAt"
      FROM public."Auction"
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;

    const parent = parents[0];

    if (
      parents.length !== 1 || !parent ||
      parent.mode !== 'CUSTOM' ||
      parent.format !== 'CUSTOM_RETENTION' ||
      parent.status !== 'DRAFT' ||
      parent.phase !== 'IDLE' ||
      parent.configurationLockedAt !== null ||
      parent.queueFinalizedAt !== null
    ) conflict();

    const owners = await tx.$queryRaw<Array<{ invitationId: string }>>`
      SELECT o."invitationId"
      FROM public."AuctionCustomRetentionOwnership" o
      JOIN public."AuctionCustomRetentionOwnerInvitation" i
        ON i.id = o."invitationId"
      WHERE o."auctionId" = ${id}::uuid
        AND o."teamCode" = ${teamCode}
        AND o."ownerUserId" = ${actor.userId}::uuid
        AND i."consumedAt" IS NOT NULL
        AND i."revokedAt" IS NULL
    `;

    if (owners.length !== 1) denied();

    const stored = await readStored(tx, id);
    if (!stored) conflict();

    const draft = verifyStored(stored, id);

    ensureDecisionBinding(draft, binding);

    const settings = await loadDecisionConfig(tx, id, binding);
    if (!settings) conflict();

    if (settings.removedTeamCodes.includes(teamCode)) conflict();

    if (
      !draft.payload.teams.some(team => team.teamCode === teamCode)
    ) conflict();

    validateDecisionFinance(
      draft,
      settings,
      selections.map(selection => ({ ...selection, teamCode })),
    );

    const existing = await tx.$queryRaw<Array<{ teamCode: string }>>`
      SELECT "teamCode"
      FROM public."AuctionCustomRetentionTeamDecision"
      WHERE "auctionId" = ${id}::uuid
        AND "draftRevision" = ${binding.draftRevision}
        AND "teamCode" = ${teamCode}
    `;

    if (existing.length !== 0) conflict();

    const invitationId = owners[0]!.invitationId;

    const digest = decisionDigest(
      'cricket:retention-owner-decision:v1',
      id,
      binding,
      { teamCode, invitationId, selections },
    );

    const inserted = await tx.$executeRaw`
      INSERT INTO public."AuctionCustomRetentionTeamDecision"
      (
        "auctionId", "draftRevision", "draftDigest",
        "teamCode", "invitationId", selections,
        "contentDigest", "createdAt"
      )
      VALUES (
        ${id}::uuid,
        ${binding.draftRevision},
        ${binding.draftDigest},
        ${teamCode},
        ${invitationId}::uuid,
        ${canonicalSnapshotJson(selections)}::jsonb,
        ${digest},
        clock_timestamp() AT TIME ZONE 'UTC'
      )
    `;

    if (inserted !== 1) conflict();

    assertFresh(authenticated, actor);

    return {
      auctionId: id,
      ...binding,
      teamCode,
      finalized: true as const,
      selections,
      contentDigest: digest,
    };
  }, transactionOptions);
}

/**
 * Server-owned finalization selection source.
 * Must run within the existing locked finalization transaction.
 */
export const storedCustomRetentionSelectionSource:
  CustomRetentionFinalizationSelectionSource = Object.freeze({

  async loadFinalized(tx: Tx, binding: {
    auctionId: string;
    draftRevision: number;
    draftDigest: string;
  }): Promise<FinalizedCustomRetentionSelections | null> {
    const { auctionId } = binding;

    const revisionBinding = {
      draftRevision: binding.draftRevision,
      draftDigest: binding.draftDigest,
    };

    const stored = await readStored(tx, auctionId);
    if (!stored) return null;

    const draft = verifyStored(stored, auctionId);

    ensureDecisionBinding(draft, revisionBinding);

    const settings = await loadDecisionConfig(
      tx, auctionId, revisionBinding,
    );

    if (!settings) return null;

    const rows = await tx.$queryRaw<Array<{
      teamCode: string;
      ownerUserId: string;
      invitationId: string;
      draftDigest: string;
      selections: unknown;
      contentDigest: string;
    }>>`
      SELECT d."teamCode", o."ownerUserId", d."invitationId",
             d."draftDigest", d.selections, d."contentDigest"
      FROM public."AuctionCustomRetentionTeamDecision" d
      JOIN public."AuctionCustomRetentionOwnership" o
        ON o."invitationId" = d."invitationId"
       AND o."auctionId" = d."auctionId"
       AND o."teamCode" = d."teamCode"
      JOIN public."AuctionCustomRetentionOwnerInvitation" i
        ON i.id = o."invitationId"
      WHERE d."auctionId" = ${auctionId}::uuid
        AND d."draftRevision" = ${binding.draftRevision}
        AND i."consumedAt" IS NOT NULL
        AND i."revokedAt" IS NULL
      ORDER BY d."teamCode"
    `;

    const expected = draft.payload.teams
      .map(team => team.teamCode)
      .filter(code => !settings.removedTeamCodes.includes(code));

    if (
      rows.length !== expected.length ||
      rows.some(row => !expected.includes(row.teamCode))
    ) return null;

    const teams = rows.map(row => {
      const selections = decisionSelections(row.selections);

      if (
        row.draftDigest !== binding.draftDigest ||
        row.contentDigest !== decisionDigest(
          'cricket:retention-owner-decision:v1',
          auctionId,
          revisionBinding,
          {
            teamCode: row.teamCode,
            invitationId: row.invitationId,
            selections,
          },
        )
      ) conflict();

      return {
        teamCode: row.teamCode,
        ownerUserId: row.ownerUserId,
        revision: 1,
        finalized: true as const,
        selections,
      };
    });

    validateDecisionFinance(
      draft,
      settings,
      teams.flatMap(team => team.selections.map(
        selection => ({ ...selection, teamCode: team.teamCode })
      )),
    );

    if (
      settings.minimumSquadSize === undefined ||
      settings.bidIncrements === undefined
    ) {
      return null;
    }

    return {
      auctionId,
      ...revisionBinding,
      ...settings,
      teams,
    };
  },
});


/** Host-only read of the current retention configuration and readiness. */
export async function readAuthorizedCustomRetentionDecisionConfig(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx, authenticated, { auctionId: id, permission: 'CONFIGURE' },
    );

    await requireWritable(tx, id, actor);
    assertFresh(authenticated, actor);

    const stored = await readStored(tx, id);
    if (!stored) conflict();

    const draft = verifyStored(stored, id);

    const binding = {
      draftRevision: draft.revision,
      draftDigest: draft.contentDigest,
    };

    const settings = await loadDecisionConfig(tx, id, binding);

    const rows = await tx.$queryRaw<Array<{
      teamCode: string;
      ownerUserId: string;
      finalized: boolean;
    }>>`
      SELECT o."teamCode", o."ownerUserId",
             (d."invitationId" IS NOT NULL) AS finalized
      FROM public."AuctionCustomRetentionOwnership" o
      JOIN public."AuctionCustomRetentionOwnerInvitation" i
        ON i.id = o."invitationId"
      LEFT JOIN public."AuctionCustomRetentionTeamDecision" d
        ON d."auctionId" = o."auctionId"
       AND d."teamCode" = o."teamCode"
       AND d."invitationId" = o."invitationId"
       AND d."draftRevision" = ${binding.draftRevision}
       AND d."draftDigest" = ${binding.draftDigest}
      WHERE o."auctionId" = ${id}::uuid
        AND i."consumedAt" IS NOT NULL
        AND i."revokedAt" IS NULL
      ORDER BY o."teamCode"
    `;

    const teams = draft.payload.teams.map(team => {
      const owner = rows.find(row => row.teamCode === team.teamCode);

      return {
        teamCode: team.teamCode,
        ownerUserId: owner?.ownerUserId ?? null,
        finalized: owner?.finalized ?? false,
      };
    });

    assertFresh(authenticated, actor);

    return { auctionId: id, ...binding, settings, teams };
  }, transactionOptions);
}

/**
 * Read-only authenticated finalized-state recovery for Fully Customised
 * Custom Retention auctions.
 *
 * Uses canonical lock order (`User -> AuthSession -> Auction`), authorizes
 * only the auction host or an accepted participating team owner, reconciles
 * permanent finalization provenance, teams, retained players, queued
 * players, allocations, and purses, and fails closed if authoritative live
 * rules are missing or corrupted. Never mutates state.
 */
export async function readAuthorizedInitializedCustomRetentionState(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
) {
  if (!isValidUserId(auctionId)) denied();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await authorizeAuctionTransaction(
      tx,
      authenticated,
      {
        auctionId: id,
        permission: 'WATCH',
      },
    );

    assertFresh(authenticated, actor);

    const auction = await tx.auction.findUnique({
      where: { id: actor.auctionId },
    });

    if (
      !auction ||
      auction.id !== id ||
      auction.mode !== 'CUSTOM' ||
      auction.format !== 'CUSTOM_RETENTION'
    ) {
      denied();
    }

    if (auction.configurationLockedAt === null) {
      conflict();
    }

    const [teamRows, retainedRows, queueRows, allocationRows, provRows] =
      await Promise.all([
        tx.auctionTeam.findMany({
          where: { auctionId: id },
          orderBy: { teamCode: 'asc' },
        }),
        tx.auctionRetainedPlayer.findMany({ where: { auctionId: id } }),
        tx.auctionPlayer.findMany({
          where: { auctionId: id },
          orderBy: { queueOrder: 'asc' },
          include: { player: true },
        }),
        tx.auctionPlayerAllocation.findMany({ where: { auctionId: id } }),
        tx.$queryRaw<Array<{
          draftRevision: number;
          draftDigest: string;
          payload: unknown;
        }>>`
          SELECT "draftRevision", "draftDigest", payload
          FROM public."AuctionCustomRetentionFinalizationProvenance"
          WHERE "auctionId" = ${id}::uuid
        `,
      ]);

    const isHost = auction.hostUserId === actor.userId;
    const isOwner = teamRows.some(team => team.ownerUserId === actor.userId);
    if (!isHost && !isOwner) {
      denied();
    }

    if (provRows.length !== 1) {
      conflict();
    }

    const provenance = provRows[0]!;
    const provPayload = provenance.payload as Record<string, unknown> | null;
    if (
      !provPayload ||
      typeof provPayload !== 'object' ||
      Array.isArray(provPayload) ||
      provPayload.auctionId !== id ||
      provPayload.draftRevision !== provenance.draftRevision ||
      provPayload.draftDigest !== provenance.draftDigest
    ) {
      conflict();
    }

    const hasLiveRules =
      Object.prototype.hasOwnProperty.call(provPayload, 'minimumSquadSize') &&
      Object.prototype.hasOwnProperty.call(provPayload, 'bidIncrements');
    if (!hasLiveRules) {
      // Fail closed: do not silently assign default live rules.
      conflict();
    }

    const validatedLiveRules = validateCustomRetentionLiveRuleSettings({
      minimumSquadSize: provPayload.minimumSquadSize,
      maximumSquadSize: provPayload.maximumSquadSize,
      maximumOverseasPlayers: provPayload.maximumOverseasPlayers ?? null,
      bidIncrements: provPayload.bidIncrements,
    });

    const teamById = new Map(teamRows.map(team => [team.id, team]));
    const soldByTeam = new Map<string, bigint>();
    for (const player of queueRows) {
      if (player.status === 'SOLD' && player.teamId && player.soldPrice) {
        const cents = BigInt(player.soldPrice.toFixed(2).replace('.', ''));
        soldByTeam.set(
          player.teamId,
          (soldByTeam.get(player.teamId) ?? 0n) + cents,
        );
      }
    }

    for (const team of teamRows) {
      const totalCents = BigInt(team.totalPurse.toFixed(2).replace('.', ''));
      const retainedCents = BigInt(team.retentionDeduction.toFixed(2).replace('.', ''));
      const soldCents = soldByTeam.get(team.id) ?? 0n;
      const remainingCents = BigInt(team.remainingPurse.toFixed(2).replace('.', ''));
      if (
        !team.ownerUserId ||
        team.retentionInitializedAt === null ||
        remainingCents < 0n ||
        totalCents !== retainedCents + soldCents + remainingCents
      ) {
        conflict();
      }
    }

    const retainedIds = new Set(retainedRows.map(row => row.playerId));
    for (const player of queueRows) {
      if (retainedIds.has(player.playerId)) {
        conflict();
      }
    }

    const expectedAllocCount = retainedRows.length + queueRows.length;
    if (allocationRows.length !== expectedAllocCount) {
      conflict();
    }

    const retainedByTeam = new Map<string, Array<{
      playerId: string;
      salary: string;
      purseDeduction: string;
      retentionSlot: number | null;
    }>>();

    for (const row of retainedRows) {
      const team = teamById.get(row.teamId);
      if (!team) conflict();
      const list = retainedByTeam.get(team.teamCode) ?? [];
      list.push({
        playerId: row.playerId,
        salary: row.salary?.toFixed(2) ?? '0.00',
        purseDeduction: row.purseDeduction?.toFixed(2) ?? '0.00',
        retentionSlot: row.retentionSlot,
      });
      retainedByTeam.set(team.teamCode, list);
    }

    assertFresh(authenticated, actor);

    return {
      auctionId: id,
      name: auction.name,
      format: 'CUSTOM_RETENTION' as const,
      mode: 'CUSTOM' as const,
      status: auction.status,
      phase: auction.phase,
      initialized: true as const,
      draftRevision: provenance.draftRevision,
      draftDigest: provenance.draftDigest,
      configurationLockedAt: auction.configurationLockedAt.toISOString(),
      queueFinalized: auction.queueFinalizedAt !== null,
      queueFinalizedAt: auction.queueFinalizedAt?.toISOString() ?? null,
      currency: String(provPayload.currency),
      queueMode: auction.queueMode as 'ALL_PLAYERS' | 'SET_WISE',
      maximumSquadSize: Number(provPayload.maximumSquadSize),
      minimumSquadSize: validatedLiveRules.minimumSquadSize,
      maximumOverseasPlayers: null,
      maximumRetentionSlots: Number(provPayload.maximumRetentionSlots),
      minimumRetentionPrice: String(provPayload.minimumRetentionPrice),
      rtmEnabled: Boolean(provPayload.rtmEnabled),
      bidIncrements: validatedLiveRules.bidIncrements,
      teams: teamRows.map(team => {
        const teamRetained = retainedByTeam.get(team.teamCode) ?? [];
        return {
          id: team.id,
          teamCode: team.teamCode,
          teamName: team.teamName,
          ownerUserId: team.ownerUserId,
          totalPurse: team.totalPurse.toFixed(2),
          retentionDeduction: team.retentionDeduction.toFixed(2),
          remainingPurse: team.remainingPurse.toFixed(2),
          retainedCount: teamRetained.length,
          retainedPlayers: teamRetained,
        };
      }),
      retainedPlayerCount: retainedRows.length,
      releasedPoolCount: queueRows.length,
    };
  }, transactionOptions);
}

/** Accepted owner reads only their own previous squad and decision. */
export async function readAuthorizedCustomRetentionTeamDecision(
  prisma: Client,
  authenticated: AuthenticatedSession,
  auctionId: string,
  teamCode: string,
) {
  if (
    !isValidUserId(auctionId) ||
    typeof teamCode !== 'string' ||
    !teamCode ||
    teamCode.length > 2048
  ) denied();

  const id = auctionId.toLowerCase();

  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;

    const actor = await lockAndValidateAuctionActor(tx, authenticated);

    assertFresh(authenticated, actor);

    const parents = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM public."Auction"
      WHERE id = ${id}::uuid
        AND mode::text = 'CUSTOM'
        AND format::text = 'CUSTOM_RETENTION'
        AND status::text = 'DRAFT'
        AND phase::text = 'IDLE'
        AND "configurationLockedAt" IS NULL
        AND "queueFinalizedAt" IS NULL
      FOR UPDATE
    `;

    if (parents.length !== 1) conflict();

    const owners = await tx.$queryRaw<Array<{ invitationId: string }>>`
      SELECT o."invitationId"
      FROM public."AuctionCustomRetentionOwnership" o
      JOIN public."AuctionCustomRetentionOwnerInvitation" i
        ON i.id = o."invitationId"
      WHERE o."auctionId" = ${id}::uuid
        AND o."teamCode" = ${teamCode}
        AND o."ownerUserId" = ${actor.userId}::uuid
        AND i."consumedAt" IS NOT NULL
        AND i."revokedAt" IS NULL
    `;

    if (owners.length !== 1) denied();

    const invitationId = owners[0]!.invitationId;

    const stored = await readStored(tx, id);
    if (!stored) conflict();

    const draft = verifyStored(stored, id);

    const team = draft.payload.teams.find(
      item => item.teamCode === teamCode
    );

    if (!team) conflict();

    const binding = {
      draftRevision: draft.revision,
      draftDigest: draft.contentDigest,
    };

    const settings = await loadDecisionConfig(tx, id, binding);

    const rows = await tx.$queryRaw<Array<{
      selections: unknown;
      contentDigest: string;
      draftDigest: string;
    }>>`
      SELECT selections, "contentDigest", "draftDigest"
      FROM public."AuctionCustomRetentionTeamDecision"
      WHERE "auctionId" = ${id}::uuid
        AND "teamCode" = ${teamCode}
        AND "invitationId" = ${invitationId}::uuid
        AND "draftRevision" = ${binding.draftRevision}
    `;

    if (rows.length > 1) conflict();

    const decision = rows[0];

    const selections = decision
      ? decisionSelections(decision.selections)
      : [];

    if (
      decision &&
      (
        decision.draftDigest !== binding.draftDigest ||
        decision.contentDigest !== decisionDigest(
          'cricket:retention-owner-decision:v1',
          id,
          binding,
          { teamCode, invitationId, selections },
        )
      )
    ) conflict();

    assertFresh(authenticated, actor);

    return {
      auctionId: id,
      ...binding,
      team,
      settings,
      currency: draft.payload.currency,
      previousPlayers: draft.payload.previousPlayers.filter(
        player => player.previousTeamCode === teamCode
      ),
      finalized: decision !== undefined,
      selections,
    };
  }, transactionOptions);
}
