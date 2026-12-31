import { ConflictException } from '@nestjs/common';

type Attempt = Readonly<{
  attemptId: string;
  auctionId: string;
  auctionPlayerId: string;
  status: 'SOLD' | 'UNSOLD' | 'NOT_AUCTIONED';
  basePrice: string;
  soldPrice: string | null;
  teamId: string | null;
  biddingStartedAt: Date | null;
  biddingEndsAt: Date | null;
  completedAt: Date | null;
}>;

type HistoricalBid = Readonly<{
  id: string;
  auctionId: string;
  auctionPlayerId: string;
  reauctionAttemptId: string | null;
  teamId: string;
  amount: string;
  status: 'VALID' | 'INVALID';
  createdAt: Date;
}>;

type Team = Readonly<{
  teamId: string;
  squadCompletedAt: Date | null;
}>;

type Input = Readonly<{
  auctionId: string;
  attempts: readonly Attempt[];
  bids: readonly HistoricalBid[];
  teams: readonly Team[];
  now: Date;
}>;

type VerifiedResult = Readonly<{
  attemptId: string;
  winningBidId: string | null;
  winningTeamId: string | null;
  winningAmount: string | null;
}>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const MONEY = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function reject(reason: string): never {
  throw new ConflictException(reason);
}

function money(value: string): bigint {
  if (typeof value !== 'string' || !MONEY.test(value)) {
    reject('Invalid historical bid amount');
  }

  return BigInt(value.replace('.', ''));
}

function time(value: Date | null): number {
  if (!(value instanceof Date)) {
    reject('Missing historical timestamp');
  }

  const result = value.getTime();

  if (!Number.isFinite(result)) {
    reject('Invalid historical timestamp');
  }

  return result;
}

/**
 * Verify terminal reauction results against attempt-specific bids.
 *
 * This is a pure policy. The caller must supply every relevant
 * reauction bid under the authoritative parent transaction lock.
 *
 * Original auction bids must be validated independently.
 * This policy does not replay bid increments or historical
 * financial eligibility at each individual bid.
 */
export function verifyFreshSquadReauctionBidHistory(
  input: Input,
): readonly VerifiedResult[] {
  const now = time(input.now);

  if (
    !UUID.test(input.auctionId) ||
    !Array.isArray(input.attempts) ||
    !Array.isArray(input.bids) ||
    !Array.isArray(input.teams) ||
    input.teams.length < 2
  ) {
    reject('Invalid historical bid verification input');
  }

  const teams = new Map<string, number | null>();

  for (const team of input.teams) {
    if (
      !UUID.test(team.teamId) ||
      teams.has(team.teamId)
    ) {
      reject('Invalid historical bid team identity');
    }

    const completed =
      team.squadCompletedAt === null
        ? null
        : time(team.squadCompletedAt);

    if (completed !== null && completed > now) {
      reject('Future squad completion timestamp');
    }

    teams.set(team.teamId, completed);
  }

  const attempts = new Map<string, Attempt>();

  const bidsByAttempt = new Map<
    string,
    HistoricalBid[]
  >();

  for (const attempt of input.attempts) {
    if (
      !UUID.test(attempt.attemptId) ||
      !UUID.test(attempt.auctionPlayerId) ||
      attempt.auctionId !== input.auctionId ||
      attempts.has(attempt.attemptId) ||
      money(attempt.basePrice) <= 0n
    ) {
      reject('Invalid historical attempt identity');
    }

    if (attempt.status === 'NOT_AUCTIONED') {
      if (
        attempt.biddingStartedAt !== null ||
        attempt.biddingEndsAt !== null ||
        attempt.completedAt !== null ||
        attempt.teamId !== null ||
        attempt.soldPrice !== null
      ) {
        reject('Unpresented attempt contains auction data');
      }
    } else if (
      attempt.status === 'SOLD' ||
      attempt.status === 'UNSOLD'
    ) {
      const started = time(attempt.biddingStartedAt);
      const ended = time(attempt.biddingEndsAt);
      const completed = time(attempt.completedAt);

      if (
        started >= ended ||
        ended > completed ||
        completed > now
      ) {
        reject('Invalid historical settlement window');
      }

      if (attempt.status === 'SOLD') {
        if (
          attempt.teamId === null ||
          attempt.soldPrice === null ||
          !teams.has(attempt.teamId) ||
          money(attempt.soldPrice) <
            money(attempt.basePrice)
        ) {
          reject('Invalid historical sale');
        }

        const teamCompleted =
          teams.get(attempt.teamId);

        if (
          teamCompleted !== null &&
          teamCompleted !== undefined &&
          completed > teamCompleted
        ) {
          reject('Sale occurred after squad completion');
        }
      } else if (
        attempt.teamId !== null ||
        attempt.soldPrice !== null
      ) {
        reject('Unsold attempt contains sale data');
      }
    } else {
      reject('Unresolved historical attempt');
    }

    attempts.set(attempt.attemptId, attempt);
    bidsByAttempt.set(attempt.attemptId, []);
  }

  const bidIds = new Set<string>();

  for (const bid of input.bids) {
    if (
      !UUID.test(bid.id) ||
      bidIds.has(bid.id) ||
      bid.auctionId !== input.auctionId ||
      !teams.has(bid.teamId) ||
      bid.reauctionAttemptId === null
    ) {
      reject('Invalid or unscoped historical reauction bid');
    }

    bidIds.add(bid.id);

    const attempt = attempts.get(
      bid.reauctionAttemptId,
    );

    if (
      !attempt ||
      attempt.auctionPlayerId !== bid.auctionPlayerId
    ) {
      reject('Bid references incorrect reauction attempt');
    }

    if (attempt.status === 'NOT_AUCTIONED') {
      reject('Unpresented attempt contains bids');
    }

    const created = time(bid.createdAt);

    if (
      created < time(attempt.biddingStartedAt) ||
      created >= time(attempt.biddingEndsAt) ||
      created > now
    ) {
      reject('Historical bid outside bidding window');
    }

    if (
      bid.status !== 'VALID' &&
      bid.status !== 'INVALID'
    ) {
      reject('Unknown historical bid status');
    }

    if (bid.status === 'INVALID') {
      continue;
    }

    const amount = money(bid.amount);

    if (
      amount <= 0n ||
      amount < money(attempt.basePrice)
    ) {
      reject('Valid bid below original base price');
    }

    const completed = teams.get(bid.teamId);

    if (
      completed !== null &&
      completed !== undefined &&
      created >= completed
    ) {
      reject('Bid placed by completed squad');
    }

    bidsByAttempt.get(attempt.attemptId)!.push(bid);
  }

  return Object.freeze(
    [...attempts.values()]
      .sort((a, b) =>
        a.attemptId.localeCompare(b.attemptId),
      )
      .map(attempt => {
        const valid = bidsByAttempt.get(
          attempt.attemptId,
        )!;

        valid.sort((a, b) => {
          const first = money(a.amount);
          const second = money(b.amount);

          if (first !== second) {
            return first > second ? -1 : 1;
          }

          return (
            time(a.createdAt) - time(b.createdAt) ||
            a.id.localeCompare(b.id)
          );
        });

        const winner = valid[0];

        if (attempt.status === 'SOLD') {
          if (
            !winner ||
            winner.teamId !== attempt.teamId ||
            money(winner.amount) !==
              money(attempt.soldPrice!)
          ) {
            reject('Historical sale does not match winning bid');
          }
        } else if (winner) {
          reject('Unpurchased attempt contains valid bids');
        }

        return Object.freeze({
          attemptId: attempt.attemptId,
          winningBidId: winner?.id ?? null,
          winningTeamId: winner?.teamId ?? null,
          winningAmount: winner?.amount ?? null,
        });
      }),
  );
}
