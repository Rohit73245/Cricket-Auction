const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface HistoricalReauctionRequest {
  readonly id: string;
  readonly auctionId: string;
  readonly roundId: string;
  readonly auctionPlayerId: string;
  readonly teamId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly withdrawnAt: Date | null;
}

export interface HistoricalRequestRound {
  readonly id: string;
  readonly auctionId: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly finalizedAt: Date | null;
  readonly completedAt: Date | null;
}

export interface ReauctionRequestHistoryInput {
  readonly auctionId: string;
  readonly finalReviewStartedAt: Date;
  readonly rounds: readonly HistoricalRequestRound[];
  readonly originalUnsoldPlayerIds: readonly string[];
  readonly teamIds: readonly string[];
  readonly requests: readonly HistoricalReauctionRequest[];
}

function reject(reason: string): never {
  throw new Error(`Invalid reauction request history: ${reason}`);
}

function timestamp(value: Date): number {
  if (!(value instanceof Date)) {
    reject('invalid timestamp');
  }

  const result = value.getTime();

  if (!Number.isSafeInteger(result)) {
    reject('invalid timestamp');
  }

  return result;
}

function validId(value: string): boolean {
  return typeof value === 'string' && UUID.test(value);
}

function uniqueIds(
  values: readonly string[],
): Set<string> {
  const result = new Set<string>();

  for (const value of values) {
    if (!validId(value) || result.has(value)) {
      reject('invalid or duplicate reference');
    }

    result.add(value);
  }

  return result;
}

export function verifyFinalReviewReauctionRequestHistory(
  input: ReauctionRequestHistoryInput,
): Readonly<{
  requestCount: number;
  withdrawnRequestCount: number;
}> {
  if (!validId(input.auctionId)) {
    reject('invalid auction identity');
  }

  const cutoff = timestamp(input.finalReviewStartedAt);

  const players = uniqueIds(input.originalUnsoldPlayerIds);
  const teams = uniqueIds(input.teamIds);

  const rounds = new Map<string, {
    createdAt: number;
    requestCutoff: number;
  }>();

  for (const round of input.rounds) {
    if (
      !validId(round.id) ||
      round.auctionId !== input.auctionId ||
      rounds.has(round.id)
    ) {
      reject('invalid round identity');
    }

    const createdAt = timestamp(round.createdAt);

    if (round.completedAt === null) {
      reject('unresolved round');
    }

    const completedAt = timestamp(round.completedAt);

    if (
      completedAt < createdAt ||
      completedAt > cutoff
    ) {
      reject('invalid round chronology');
    }

    let requestCutoff: number;

    if (round.status === 'CANCELLED') {
      if (round.finalizedAt !== null) {
        reject('cancelled round was finalized');
      }

      requestCutoff = completedAt;
    } else if (round.status === 'COMPLETED') {
      if (round.finalizedAt === null) {
        reject('missing finalization timestamp');
      }

      requestCutoff = timestamp(round.finalizedAt);

      if (
        requestCutoff < createdAt ||
        requestCutoff > completedAt
      ) {
        reject('invalid finalization chronology');
      }
    } else {
      reject('unresolved round');
    }

    rounds.set(round.id, {
      createdAt,
      requestCutoff,
    });
  }

  const requestIds = new Set<string>();
  const requestKeys = new Set<string>();

  let withdrawnRequestCount = 0;

  for (const request of input.requests) {
    const round = rounds.get(request.roundId);

    if (
      !validId(request.id) ||
      requestIds.has(request.id) ||
      request.auctionId !== input.auctionId ||
      !round ||
      !players.has(request.auctionPlayerId) ||
      !teams.has(request.teamId)
    ) {
      reject('invalid request scope or identity');
    }

    const key = [
      request.roundId,
      request.teamId,
      request.auctionPlayerId,
    ].join(':');

    if (requestKeys.has(key)) {
      reject('duplicate private request');
    }

    const createdAt = timestamp(request.createdAt);
    const updatedAt = timestamp(request.updatedAt);

    if (
      createdAt < round.createdAt ||
      updatedAt < createdAt ||
      updatedAt > round.requestCutoff ||
      updatedAt > cutoff
    ) {
      reject('invalid request chronology');
    }

    if (request.withdrawnAt !== null) {
      const withdrawnAt = timestamp(request.withdrawnAt);

      if (
        withdrawnAt < createdAt ||
        withdrawnAt > updatedAt
      ) {
        reject('invalid withdrawal chronology');
      }

      withdrawnRequestCount += 1;
    }

    requestIds.add(request.id);
    requestKeys.add(key);
  }

  return Object.freeze({
    requestCount: requestIds.size,
    withdrawnRequestCount,
  });
}
