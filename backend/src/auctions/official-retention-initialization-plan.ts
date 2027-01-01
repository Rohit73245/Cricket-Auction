
import {
  buildFreshSquadInitializationPlan,
} from './fresh-squad-initialization-plan.js';

import type {
  FreshSquadQueueInput,
} from './fresh-squad-queue-input.policy.js';

import { exactAuctionMoney } from './shared-auction-rules.js';

export interface OfficialRetentionTeamSource {
  readonly datasetId: string;
  readonly teamCode: string;
  readonly teamName: string;
  readonly officialTotalSpent: string | null;
  readonly officialRemainingPurse: string | null;
  readonly officialRetainedCount: number | null;
  readonly officialOverseasCount: number | null;
}

export interface OfficialRetentionPlayerSource {
  readonly datasetId: string;
  readonly playerId: string;
  readonly officialRetainedTeamCode: string | null;
  readonly officialSalary: string | null;
  readonly officialRetentionDeduction: string | null;
  readonly isOverseas: boolean | null;
  readonly isOfficialAuctionListed: boolean;
  readonly basePrice: string | null;
}

export interface OfficialRetentionPlanInput {
  readonly datasetId: string;
  readonly teamPurse: string;
  readonly maximumSquadSize: number;
  readonly selectedTeamCodes: readonly string[];
  readonly datasetTeams: readonly OfficialRetentionTeamSource[];
  readonly datasetPlayers: readonly OfficialRetentionPlayerSource[];
}

export interface OfficialRetentionPlayerPlan {
  readonly playerId: string;
  readonly teamCode: string;
  readonly salary: string;
  readonly retentionDeduction: string;
}

const DECIMAL = /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function reject(reason: string): never {
  throw new Error(`Invalid official retention plan: ${reason}`);
}

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value
  );
}

function money(value: unknown): string {
  if (typeof value !== 'string' || !DECIMAL.test(value)) {
    return reject('noncanonical monetary value');
  }

  exactAuctionMoney(value);
  return value;
}

function count(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    return reject('invalid inventory count');
  }

  return value;
}

/**
 * Pure initialization calculation.
 *
 * Callers must establish authorization, snapshot binding,
 * digest integrity and applicable readiness separately.
 * This function grants no publication or activation authority.
 */
export function buildOfficialRetentionInitializationPlan(
  input: OfficialRetentionPlanInput,
) {
  if (!text(input.datasetId)) {
    reject('invalid dataset identifier');
  }

  const totalPurse = money(input.teamPurse);
  const total = exactAuctionMoney(totalPurse);

  if (
    total <= 0n ||
    !Number.isSafeInteger(input.maximumSquadSize) ||
    input.maximumSquadSize < 1
  ) {
    reject('invalid auction limits');
  }

  const teams = new Map<string, OfficialRetentionTeamSource>();

  for (const team of input.datasetTeams) {
    if (
      team.datasetId !== input.datasetId ||
      !text(team.teamCode) ||
      !text(team.teamName) ||
      teams.has(team.teamCode)
    ) {
      reject('invalid or duplicate dataset team');
    }

    teams.set(team.teamCode, team);
  }

  const selected = new Set(input.selectedTeamCodes);

  if (
    selected.size < 2 ||
    selected.size !== input.selectedTeamCodes.length ||
    [...selected].some(code => !teams.has(code))
  ) {
    reject('invalid participating teams');
  }

  const seenPlayers = new Set<string>();
  const retainedByTeam = new Map<
    string,
    OfficialRetentionPlayerSource[]
  >();

  const auctionPlayerIds: string[] = [];

  for (const player of input.datasetPlayers) {
    if (
      player.datasetId !== input.datasetId ||
      !text(player.playerId) ||
      seenPlayers.has(player.playerId) ||
      typeof player.isOfficialAuctionListed !== 'boolean'
    ) {
      reject('invalid or duplicate dataset player');
    }

    seenPlayers.add(player.playerId);

    if (player.officialRetainedTeamCode !== null) {
      const code = player.officialRetainedTeamCode;

      if (!teams.has(code)) {
        reject('unknown official retained team');
      }

      if (selected.has(code)) {
        const rows = retainedByTeam.get(code) ?? [];
        rows.push(player);
        retainedByTeam.set(code, rows);
      }

      // All officially retained players are excluded from
      // the auction pool, including nonparticipating teams.
      continue;
    }

    if (player.isOfficialAuctionListed) {
      if (exactAuctionMoney(money(player.basePrice)) <= 0n) {
        reject('invalid official auction base price');
      }

      auctionPlayerIds.push(player.playerId);
    }
  }

  const retainedPlayers: OfficialRetentionPlayerPlan[] = [];

  const initializedTeams = input.selectedTeamCodes.map(code => {
    const team = teams.get(code);

    if (!team) {
      return reject('missing participating team');
    }

    const spent = money(team.officialTotalSpent);
    const remaining = money(team.officialRemainingPurse);

    if (
      exactAuctionMoney(spent) +
      exactAuctionMoney(remaining) !== total
    ) {
      reject('official purse reconciliation mismatch');
    }

    const rows = retainedByTeam.get(code) ?? [];

    if (
      rows.length !== count(team.officialRetainedCount) ||
      rows.length > input.maximumSquadSize
    ) {
      reject('official retained inventory mismatch');
    }

    let sum = 0n;
    let overseas = 0;

    for (const player of rows) {
      if (typeof player.isOverseas !== 'boolean') {
        reject('invalid retained player classification');
      }

      if (player.isOverseas) {
        overseas++;
      }

      const salary = money(player.officialSalary);
      const deduction = money(player.officialRetentionDeduction);

      if (exactAuctionMoney(salary) <= 0n) {
        reject('invalid official retained salary');
      }

      sum += exactAuctionMoney(deduction);

      retainedPlayers.push(Object.freeze({
        playerId: player.playerId,
        teamCode: code,
        salary,
        retentionDeduction: deduction,
      }));
    }

    if (overseas !== count(team.officialOverseasCount)) {
      reject('official overseas inventory mismatch');
    }

    if (sum !== exactAuctionMoney(spent)) {
      reject('official retention deduction mismatch');
    }

    return Object.freeze({
      teamCode: code,
      teamName: team.teamName,
      totalPurse,
      remainingPurse: remaining,
      retentionDeduction: spent,
    });
  });

  // Membership only. Queue ordering remains the responsibility
  // of the existing shared queue initialization contracts.
  return Object.freeze({
    teams: Object.freeze(initializedTeams),
    retainedPlayers: Object.freeze(retainedPlayers),
    auctionPlayerIds: Object.freeze(auctionPlayerIds),
  });
}


export type OfficialRetentionDraftPlanInput =
  Omit<OfficialRetentionPlanInput, 'datasetPlayers'> & {
    readonly datasetPlayers: readonly (
      OfficialRetentionPlayerSource &
      FreshSquadQueueInput['datasetPlayers'][number]
    )[];
    readonly queueMode: FreshSquadQueueInput['queueMode'];
    readonly excludedPlayerIds: readonly string[];
  };

/**
 * Combines the official retained-squad calculation with
 * the existing deterministic queue planning implementation.
 *
 * The caller must authorize the host, verify bound snapshots
 * and persist the complete result within one transaction.
 */
export function buildOfficialRetentionDraftPlan(
  input: OfficialRetentionDraftPlanInput,
) {
  if (
    input.queueMode !== 'ALL_PLAYERS' &&
    input.queueMode !== 'SET_WISE'
  ) {
    reject('invalid official queue mode');
  }

  // Preserve the official auction pool without introducing
  // a new host-exclusion policy for this format.
  if (
    !Array.isArray(input.excludedPlayerIds) ||
    input.excludedPlayerIds.length !== 0
  ) {
    reject('official auction pool exclusions are unavailable');
  }

  const retention = buildOfficialRetentionInitializationPlan(input);

  const eligibleIds = new Set(retention.auctionPlayerIds);

  if (eligibleIds.size === 0) {
    reject('empty official auction player pool');
  }

  const officialRows = input.datasetPlayers.filter(
    player => eligibleIds.has(player.playerId),
  );

  const sourceById = new Map(
    officialRows.map(player => [player.playerId, player]),
  );

  const queue = buildFreshSquadInitializationPlan({
    datasetId: input.datasetId,
    datasetPlayers: officialRows,
    excludedPlayerIds: [],
    queueMode: input.queueMode,
  });

  if (
    queue.datasetId !== input.datasetId ||
    queue.queueMode !== input.queueMode ||
    queue.playerCount !== eligibleIds.size ||
    queue.players.length !== eligibleIds.size
  ) {
    reject('official queue inventory mismatch');
  }

  const seen = new Set<string>();

  for (let index = 0; index < queue.players.length; index++) {
    const row = queue.players[index];
    const source = sourceById.get(row.playerId);

    if (
      !source ||
      seen.has(row.playerId) ||
      row.basePrice !== source.basePrice ||
      row.officialSerial !== source.officialSerial ||
      row.queueOrder !== index + 1 ||
      row.status !== 'QUEUED' ||
      row.teamId !== null ||
      row.soldPrice !== null
    ) {
      reject('invalid official auction queue allocation');
    }

    seen.add(row.playerId);
  }

  return Object.freeze({
    retention,
    queue,
  });
}
