import { AuctionPlayer } from '../services/auction';

export type AuctionResult = Omit<
  AuctionPlayer,
  'biddingEndsAt' | 'bids'
>;

export function mergeAuctionResults(
  existing: AuctionResult[],
  incoming: AuctionResult[],
): AuctionResult[] {
  const results = new Map<string, AuctionResult>();

  for (const player of [...existing, ...incoming]) {
    if (player.status !== 'SOLD' && player.status !== 'UNSOLD') {
      continue;
    }

    const result: AuctionResult = {
      id: player.id,
      status: player.status,
      queueOrder: player.queueOrder,
      setNumber: player.setNumber,
      setCode: player.setCode,
      setAssignmentSource: player.setAssignmentSource,
      completedAt: player.completedAt,
      basePrice: player.basePrice,
      soldPrice: player.soldPrice,
      player: player.player,
      team: player.team,
    };

    const previous = results.get(result.id);

    if (!previous || completionTime(result) >= completionTime(previous)) {
      results.set(result.id, result);
    }
  }

  return [...results.values()].sort(
    (a, b) =>
      completionTime(b) - completionTime(a) ||
      b.queueOrder - a.queueOrder ||
      a.id.localeCompare(b.id),
  );
}

function completionTime(result: AuctionResult): number {
  const time = Date.parse(result.completedAt ?? '');
  return Number.isFinite(time) ? time : 0;
}
