import { ConflictException } from '@nestjs/common';

type OriginalResult = Readonly<{
  auctionPlayerId: string;
  status: 'SOLD' | 'UNSOLD';
  basePrice: string;
  soldPrice: string | null;
  teamId: string | null;
  isOverseas: boolean;
}>;

type HistoricalAttempt = Readonly<{
  attemptId: string;
  auctionPlayerId: string;
  roundNumber: number;
  status: 'SOLD' | 'UNSOLD' | 'NOT_AUCTIONED';
  basePrice: string;
  soldPrice: string | null;
  teamId: string | null;
}>;

type Team = Readonly<{
  teamId: string;
  totalPurse: string;
  remainingPurse: string;
}>;

type AccountingInput = Readonly<{
  originalResults: readonly OriginalResult[];
  attempts: readonly HistoricalAttempt[];
  teams: readonly Team[];
}>;

type TeamAccounting = Readonly<{
  teamId: string;
  squadSize: number;
  overseasPlayers: number;
  spentMinor: bigint;
  remainingMinor: bigint;
  purchasedPlayerIds: readonly string[];
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const MONEY = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function reject(reason: string): never {
  throw new ConflictException(reason);
}

function money(value: string): bigint {
  if (typeof value !== 'string' || !MONEY.test(value)) {
    reject('Invalid historical monetary value');
  }

  return BigInt(value.replace('.', ''));
}

/**
 * Pure accounting for settled Fresh Squad purchases.
 *
 * Original results remain immutable. Reauction purchases
 * are accounted for separately and combined exactly once.
 *
 * The caller must independently verify round lifecycle,
 * bid history, snapshot membership and parent ownership.
 */
export function reconcileFreshSquadReauctionAccounting(
  input: AccountingInput,
): readonly TeamAccounting[] {
  if (
    !Array.isArray(input.teams) ||
    input.teams.length < 2 ||
    !Array.isArray(input.originalResults) ||
    input.originalResults.length === 0 ||
    !Array.isArray(input.attempts)
  ) {
    reject('Incomplete historical accounting input');
  }

  const teams = new Map<string, {
    total: bigint;
    remaining: bigint;
    spent: bigint;
    overseas: number;
    players: string[];
  }>();

  for (const team of input.teams) {
    if (!UUID.test(team.teamId) || teams.has(team.teamId)) {
      reject('Invalid historical team identity');
    }

    const total = money(team.totalPurse);
    const remaining = money(team.remainingPurse);

    if (total <= 0n || remaining > total) {
      reject('Invalid historical team purse');
    }

    teams.set(team.teamId, {
      total,
      remaining,
      spent: 0n,
      overseas: 0,
      players: [],
    });
  }

  const originals = new Map<string, OriginalResult>();
  const soldPlayers = new Set<string>();

  function recordSale(
    player: OriginalResult,
    teamId: string | null,
    soldPrice: string | null,
  ): void {
    if (
      teamId === null ||
      soldPrice === null ||
      soldPlayers.has(player.auctionPlayerId)
    ) {
      reject('Invalid or duplicate historical sale');
    }

    const team = teams.get(teamId);

    if (!team) {
      reject('Historical sale references unknown team');
    }

    const price = money(soldPrice);

    if (price < money(player.basePrice) || price <= 0n) {
      reject('Historical sale below original base price');
    }

    soldPlayers.add(player.auctionPlayerId);

    team.spent += price;

    if (team.spent > team.total) {
      reject('Historical purchases exceed team purse');
    }

    team.players.push(player.auctionPlayerId);

    if (player.isOverseas) {
      team.overseas++;
    }
  }

  for (const player of input.originalResults) {
    if (
      !UUID.test(player.auctionPlayerId) ||
      originals.has(player.auctionPlayerId) ||
      typeof player.isOverseas !== 'boolean' ||
      money(player.basePrice) <= 0n
    ) {
      reject('Invalid original auction result');
    }

    originals.set(player.auctionPlayerId, player);

    if (player.status === 'SOLD') {
      recordSale(player, player.teamId, player.soldPrice);
    } else if (player.status === 'UNSOLD') {
      if (player.teamId !== null || player.soldPrice !== null) {
        reject('Unsold original result contains sale data');
      }
    } else {
      reject('Original auction result is unresolved');
    }
  }

  const attemptIds = new Set<string>();
  const roundPlayers = new Set<string>();
  const retiredPlayers = new Set<string>();

  const attempts = [...input.attempts].sort(
    (a, b) => a.roundNumber - b.roundNumber,
  );

  for (const attempt of attempts) {
    if (
      !UUID.test(attempt.attemptId) ||
      attemptIds.has(attempt.attemptId) ||
      !Number.isSafeInteger(attempt.roundNumber) ||
      attempt.roundNumber <= 0 ||
      attempt.roundNumber > 2147483647
    ) {
      reject('Invalid historical attempt identity');
    }

    attemptIds.add(attempt.attemptId);

    const player = originals.get(attempt.auctionPlayerId);

    if (!player || player.status !== 'UNSOLD') {
      reject('Attempt does not reference an original unsold player');
    }

    if (money(attempt.basePrice) !== money(player.basePrice)) {
      reject('Reauction changed the original base price');
    }

    const key =
      `${attempt.roundNumber}:${attempt.auctionPlayerId}`;

    if (
      roundPlayers.has(key) ||
      soldPlayers.has(attempt.auctionPlayerId) ||
      retiredPlayers.has(attempt.auctionPlayerId)
    ) {
      reject('Duplicate or ineligible historical attempt');
    }

    roundPlayers.add(key);

    if (attempt.status === 'SOLD') {
      recordSale(
        player,
        attempt.teamId,
        attempt.soldPrice,
      );
    } else if (
      attempt.status === 'UNSOLD' ||
      attempt.status === 'NOT_AUCTIONED'
    ) {
      if (
        attempt.teamId !== null ||
        attempt.soldPrice !== null
      ) {
        reject('Unpurchased attempt contains sale data');
      }

      if (attempt.status === 'NOT_AUCTIONED') {
        retiredPlayers.add(attempt.auctionPlayerId);
      }
    } else {
      reject('Historical attempt is unresolved');
    }
  }

  return Object.freeze(
    [...teams.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([teamId, team]) => {
        if (team.total - team.spent !== team.remaining) {
          reject('Historical team purse reconciliation failed');
        }

        return Object.freeze({
          teamId,
          squadSize: team.players.length,
          overseasPlayers: team.overseas,
          spentMinor: team.spent,
          remainingMinor: team.remaining,
          purchasedPlayerIds: Object.freeze(
            [...team.players].sort(),
          ),
        });
      }),
  );
}
