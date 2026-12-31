import { ConflictException } from '@nestjs/common';

import {
  exactAuctionMoney,
  validateAcceptedAuctionPurchase,
  type SharedAuctionRules,
} from './shared-auction-rules.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ReauctionCandidate {
  readonly auctionPlayerId: string;
  readonly status: string;
  readonly belongsToFinalizedPool: boolean;
  readonly basePrice: string;
  readonly isOverseas: boolean | null;
}

export interface ReauctionTeam {
  readonly teamId: string;
  readonly completed: boolean;
  readonly remainingPurse: string;
  readonly currentSquadSize: number;
  readonly currentOverseasPlayers: number;
}

export interface ReauctionEligibility {
  readonly auctionPlayerId: string;
  readonly eligibleTeamIds: readonly string[];
}

/**
 * Pure eligibility policy.
 *
 * Inputs must be derived from verified persisted records
 * under the auction parent lock.
 *
 * Does not authorize requests, mutate auction state,
 * select players for the host or activate a round.
 */
export function evaluateFreshSquadReauctionEligibility(
  rules: SharedAuctionRules,
  candidates: readonly ReauctionCandidate[],
  teams: readonly ReauctionTeam[],
  minimumPlayerPrice: string,
): readonly ReauctionEligibility[] {
  const fail = (): never => {
    throw new ConflictException(
      'Invalid reauction eligibility state.',
    );
  };

  const floor = exactAuctionMoney(minimumPlayerPrice);

  if (
    floor <= 0n ||
    floor > rules.teamPurse ||
    !Array.isArray(candidates) ||
    !Array.isArray(teams) ||
    teams.length < 2
  ) {
    fail();
  }

  const validId = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length === 36 &&
    UUID.test(value);

  const teamIds = new Set<string>();

  for (const team of teams) {
    if (
      !team ||
      !validId(team.teamId) ||
      teamIds.has(team.teamId) ||
      typeof team.completed !== 'boolean' ||
      !Number.isSafeInteger(team.currentSquadSize) ||
      team.currentSquadSize < 0 ||
      !Number.isSafeInteger(team.currentOverseasPlayers) ||
      team.currentOverseasPlayers < 0 ||
      team.currentOverseasPlayers > team.currentSquadSize ||
      (
        rules.maximumSquadSize !== null &&
        team.currentSquadSize > rules.maximumSquadSize
      ) ||
      (
        rules.maximumOverseasPlayers !== null &&
        team.currentOverseasPlayers >
          rules.maximumOverseasPlayers
      ) ||
      (
        team.completed &&
        team.currentSquadSize < rules.minimumSquadSize
      )
    ) {
      fail();
    }

    const purse = exactAuctionMoney(team.remainingPurse);

    if (purse > rules.teamPurse) {
      fail();
    }

    teamIds.add(team.teamId);
  }

  const playerIds = new Set<string>();
  const result: ReauctionEligibility[] = [];

  for (const candidate of candidates) {
    if (
      !candidate ||
      !validId(candidate.auctionPlayerId) ||
      playerIds.has(candidate.auctionPlayerId) ||
      candidate.status !== 'UNSOLD' ||
      candidate.belongsToFinalizedPool !== true ||
      (
        candidate.isOverseas !== null &&
        typeof candidate.isOverseas !== 'boolean'
      )
    ) {
      fail();
    }

    playerIds.add(candidate.auctionPlayerId);

    const price = exactAuctionMoney(candidate.basePrice);

    if (price <= 0n || price < floor) {
      fail();
    }

    const amount = Number(candidate.basePrice);

    if (
      !Number.isFinite(amount) ||
      amount.toFixed(2) !== candidate.basePrice
    ) {
      fail();
    }

    const eligibleTeamIds: string[] = [];

    for (const team of teams) {
      if (team.completed) {
        continue;
      }

      if (
        candidate.isOverseas === null &&
        rules.maximumOverseasPlayers !== null
      ) {
        continue;
      }

      try {
        const accepted = validateAcceptedAuctionPurchase(
          rules,
          {
            amount,
            basePrice: candidate.basePrice,
            remainingPurse: team.remainingPurse,
            currentSquadSize: team.currentSquadSize,
            currentOverseasPlayers:
              team.currentOverseasPlayers,
            candidateIsOverseas: candidate.isOverseas,
            minimumPlayerPrice,
          },
        );

        if (accepted === price) {
          eligibleTeamIds.push(team.teamId);
        }
      } catch {
        // Purchase not eligible. Never grant eligibility
        // when the existing purchase validator rejects it.
        continue;
      }
    }

    if (eligibleTeamIds.length > 0) {
      result.push(Object.freeze({
        auctionPlayerId: candidate.auctionPlayerId,
        eligibleTeamIds: Object.freeze(eligibleTeamIds),
      }));
    }
  }

  return Object.freeze(result);
}
