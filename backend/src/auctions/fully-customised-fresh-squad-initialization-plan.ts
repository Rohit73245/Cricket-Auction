import { randomUUID } from 'node:crypto';

import {
  isValidUserId,
} from '../auth/account/account-id.policy.js';

import type {
  prepareFullyCustomisedFreshSquadDraft,
} from './fully-customised-fresh-squad-draft.js';

type Draft = ReturnType<
  typeof prepareFullyCustomisedFreshSquadDraft
>;

interface ParticipatingTeam {
  readonly teamCode: string;
  readonly ownerUserId: string;
}

interface InitializationSelection {
  readonly participatingTeams: readonly ParticipatingTeam[];
  readonly removedTeamCodes: readonly string[];
}

function reject(reason: string): never {
  throw new Error(
    `Invalid custom Fresh Squad initialization: ${reason}`,
  );
}

/**
 * Builds the inventory consumed by atomic initialization.
 *
 * The caller must obtain the draft and accepted ownership
 * selection from an authenticated, locked transaction.
 *
 * Uploaded player identifiers are provenance only.
 * They are never reused as global Player identifiers.
 *
 * Queue ordering here is provisional inventory ordering,
 * not host-approved final queue randomization.
 */
export function buildFullyCustomisedFreshSquadInitializationPlan(
  draft: Draft,
  selection: InitializationSelection,
) {
  const configured = new Map(
    draft.teams.map(team => [team.teamCode, team]),
  );

  const removed = new Set<string>();

  for (const code of selection.removedTeamCodes) {
    if (!configured.has(code) || removed.has(code)) {
      reject('unknown or duplicate removed team');
    }

    removed.add(code);
  }

  const owners = new Map<string, string>();

  for (const team of selection.participatingTeams) {
    if (
      !configured.has(team.teamCode) ||
      removed.has(team.teamCode) ||
      owners.has(team.teamCode)
    ) {
      reject('invalid participating team');
    }

    if (
      !isValidUserId(team.ownerUserId) ||
      team.ownerUserId !== team.ownerUserId.toLowerCase()
    ) {
      reject('invalid owner identity');
    }

    owners.set(team.teamCode, team.ownerUserId);
  }

  if (
    owners.size < 2 ||
    owners.size + removed.size !== configured.size
  ) {
    reject('incomplete participating team selection');
  }

  const teams = draft.teams
    .filter(team => owners.has(team.teamCode))
    .map(team => {
      const ownerUserId = owners.get(team.teamCode);

      if (!ownerUserId) reject('missing team owner');

      return Object.freeze({
        auctionId: draft.auctionId,
        teamCode: team.teamCode,
        teamName: team.teamName,
        logoUrl: team.logoUrl,
        ownerUserId,
        totalPurse: draft.teamPurse,
        remainingPurse: draft.teamPurse,
        retentionDeduction: '0.00',
        retentionPurseAdjustment: '0.00',
        retentionInitializedAt: null,
        squadCompletedAt: null,
        squadCompletionSource: null,
      });
    });

  const playerKeys = new Set<string>();

  const inventory = draft.players.map((source, index) => {
    if (playerKeys.has(source.draftPlayerKey)) {
      reject('duplicate draft player identity');
    }

    playerKeys.add(source.draftPlayerKey);

    return Object.freeze({
      auctionId: draft.auctionId,
      playerId: randomUUID(),
      draftPlayerKey: source.draftPlayerKey,
      source,
      allocationType: 'AUCTION_POOL' as const,
      queueOrder: index + 1,
      status: 'QUEUED' as const,
      teamId: null,
      soldPrice: null,
      officialSerial: null,
      setNumber: null,
      setCode: null,
      setAssignmentSource: null,
    });
  });

  if (
    inventory.length === 0 ||
    new Set(inventory.map(player => player.playerId)).size
      !== inventory.length
  ) {
    reject('invalid inventory identity');
  }

  return Object.freeze({
    auctionId: draft.auctionId,
    mode: draft.mode,
    format: draft.format,
    currency: draft.currency,
    teamPurse: draft.teamPurse,
    queueMode: draft.queueMode,
    minimumSquadSize: draft.minimumSquadSize,
    maximumSquadSize: draft.maximumSquadSize,
    maximumOverseasPlayers: null,
    bidIncrements: draft.bidIncrements,
    selectedTeams: Object.freeze(
      teams.map(team => team.teamCode),
    ),
    removedTeamCodes: Object.freeze(
      draft.teams
        .filter(team => removed.has(team.teamCode))
        .map(team => team.teamCode),
    ),
    teams: Object.freeze(teams),
    inventory: Object.freeze(inventory),
  });
}
