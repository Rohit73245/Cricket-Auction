import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import { ConflictException } from '@nestjs/common';

import {
  exactAuctionMoney,
} from './shared-auction-rules.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Bid = Readonly<{
  id: string;
  auctionId: string;
  auctionPlayerId: string;
  reauctionAttemptId: string | null;
  teamId: string;
  amount: string;
  status: string;
  createdAt: Date;
}>;

type Input = Readonly<{
  auctionId: string;
  auctionPlayerId: string;
  attemptId: string;
  basePrice: string;
  biddingStartedAt: Date;
  historicalDeadline: Date;
  pausedAt: Date;
  bids: readonly Bid[];
}>;

function reject(reason: string): never {
  throw new ConflictException(
    `Paused reauction bid history rejected: ${reason}`,
  );
}

function timestamp(value: Date): number {
  if (
    !(value instanceof Date) ||
    !Number.isSafeInteger(value.getTime())
  ) {
    reject('invalid timestamp');
  }

  return value.getTime();
}

export function capturePausedReauctionBidHistory(
  input: Input,
) {
  const start = timestamp(input.biddingStartedAt);
  const end = timestamp(input.historicalDeadline);
  const pause = timestamp(input.pausedAt);

  if (
    !UUID.test(input.auctionId) ||
    !UUID.test(input.auctionPlayerId) ||
    !UUID.test(input.attemptId) ||
    start > pause ||
    pause >= end ||
    end - pause > FRESH_SQUAD_BIDDING_MS
  ) {
    reject('invalid pause context');
  }

  const base = exactAuctionMoney(input.basePrice);

  if (base <= 0n) {
    reject('invalid base price');
  }

  const seen = new Set<string>();

  const rows = input.bids.map(bid => {
    const createdAt = timestamp(bid.createdAt);

    if (
      !UUID.test(bid.id) ||
      !UUID.test(bid.teamId) ||
      seen.has(bid.id) ||
      bid.auctionId !== input.auctionId ||
      bid.auctionPlayerId !== input.auctionPlayerId ||
      bid.reauctionAttemptId !== input.attemptId ||
      createdAt < start ||
      createdAt > pause ||
      createdAt >= end ||
      (
        bid.status !== 'VALID' &&
        bid.status !== 'INVALID'
      )
    ) {
      reject('invalid bid identity or chronology');
    }

    seen.add(bid.id);

    const amountMinor = exactAuctionMoney(bid.amount);

    if (
      amountMinor <= 0n ||
      (
        bid.status === 'VALID' &&
        amountMinor < base
      )
    ) {
      reject('invalid bid amount');
    }

    return Object.freeze({
      id: bid.id,
      auctionId: bid.auctionId,
      auctionPlayerId: bid.auctionPlayerId,
      reauctionAttemptId: bid.reauctionAttemptId,
      teamId: bid.teamId,
      amount: bid.amount,
      status: bid.status,
      createdAt,
      amountMinor,
    });
  });

  rows.sort((a, b) => (
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  ));

  const valid = rows.filter(
    row => row.status === 'VALID',
  );

  valid.sort((a, b) => {
    if (a.amountMinor !== b.amountMinor) {
      return a.amountMinor > b.amountMinor ? -1 : 1;
    }

    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt;
    }

    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const winner = valid[0] ?? null;

  return Object.freeze({
    rows: Object.freeze(rows),
    leadingBidId: winner?.id ?? null,
    leadingTeamId: winner?.teamId ?? null,
    highestBid: winner?.amount ?? null,
    validBidCount: valid.length,
    totalBidCount: rows.length,
  });
}

export function assertPausedReauctionBidHistoryUnchanged(
  before: ReturnType<typeof capturePausedReauctionBidHistory>,
  after: ReturnType<typeof capturePausedReauctionBidHistory>,
) {
  const encode = (value: typeof before) =>
    JSON.stringify(value, (_, item) =>
      typeof item === 'bigint' ? item.toString() : item,
    );

  if (encode(before) !== encode(after)) {
    reject('bid history changed during resume');
  }
}
