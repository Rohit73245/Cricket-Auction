import { ConflictException } from '@nestjs/common';

import type {
  ReauctionCandidate,
} from './fresh-squad-reauction-eligibility.policy.js';

type SettledAttempt = Readonly<{
  auctionPlayerId: string;
  roundNumber: number;
  status: 'SOLD' | 'UNSOLD' | 'NOT_AUCTIONED';
}>;

type HistoricalTeam = Readonly<{
  teamId: string;
  purchasedPlayerIds: readonly string[];
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(reason);
}

/**
 * Filters original unsold candidates using verified history.
 *
 * The caller must first validate snapshot membership, round
 * chronology, bids, purchases and purse reconciliation.
 *
 * This function is not an authorization boundary.
 */
export function filterHistoricalReauctionCandidates(
  candidates: readonly ReauctionCandidate[],
  attempts: readonly SettledAttempt[],
  teams: readonly HistoricalTeam[],
): readonly ReauctionCandidate[] {
  if (
    !Array.isArray(candidates) ||
    !Array.isArray(attempts) ||
    !Array.isArray(teams) ||
    teams.length < 2
  ) {
    reject('Invalid historical candidate input');
  }

  const originals = new Map<string, ReauctionCandidate>();

  for (const candidate of candidates) {
    if (
      !UUID.test(candidate.auctionPlayerId) ||
      originals.has(candidate.auctionPlayerId) ||
      candidate.status !== 'UNSOLD' ||
      candidate.belongsToFinalizedPool !== true
    ) {
      reject('Invalid original reauction candidate');
    }

    originals.set(candidate.auctionPlayerId, candidate);
  }

  const purchased = new Set<string>();
  const teamIds = new Set<string>();

  for (const team of teams) {
    if (
      !UUID.test(team.teamId) ||
      teamIds.has(team.teamId) ||
      !Array.isArray(team.purchasedPlayerIds)
    ) {
      reject('Invalid historical candidate team');
    }

    teamIds.add(team.teamId);

    for (const playerId of team.purchasedPlayerIds) {
      if (!UUID.test(playerId) || purchased.has(playerId)) {
        reject('Duplicate or invalid historical purchase');
      }

      purchased.add(playerId);
    }
  }

  const sold = new Set<string>();
  const omitted = new Set<string>();
  const seen = new Set<string>();

  const ordered = [...attempts].sort(
    (a, b) => a.roundNumber - b.roundNumber,
  );

  for (const attempt of ordered) {
    const playerId = attempt.auctionPlayerId;

    if (
      !originals.has(playerId) ||
      !Number.isSafeInteger(attempt.roundNumber) ||
      attempt.roundNumber < 1 ||
      attempt.roundNumber > 2147483647
    ) {
      reject('Invalid historical candidate attempt');
    }

    const key = `${attempt.roundNumber}:${playerId}`;

    if (
      seen.has(key) ||
      sold.has(playerId) ||
      omitted.has(playerId)
    ) {
      reject('Invalid repeated historical candidate attempt');
    }

    seen.add(key);

    switch (attempt.status) {
      case 'SOLD':
        if (!purchased.has(playerId)) {
          reject('Historical sale missing from squad accounting');
        }

        sold.add(playerId);
        break;

      case 'UNSOLD':
        break;

      case 'NOT_AUCTIONED':
        omitted.add(playerId);
        break;

      default:
        reject('Unresolved historical candidate attempt');
    }
  }

  for (const playerId of purchased) {
    if (originals.has(playerId) && !sold.has(playerId)) {
      reject('Historical purchase missing settled sale');
    }
  }

  return Object.freeze(
    candidates
      .filter(candidate =>
        !sold.has(candidate.auctionPlayerId) &&
        !omitted.has(candidate.auctionPlayerId),
      )
      .map(candidate => Object.freeze({ ...candidate })),
  );
}
