import { randomInt } from 'node:crypto';

export interface QueueCandidate {
  playerId: string;
  setNumber?: number | null;
  officialSerial?: number | null;
  setAssignmentSource?: string | null;
  player?: { name: string };
}

function isRetained(player: QueueCandidate): boolean {
  return player.setAssignmentSource === 'MOCK_RETAINED';
}

export function orderAuctionQueue<T extends QueueCandidate>(
  players: readonly T[],
): T[] {
  return [...players].sort((a, b) => {
    const aSet = a.setNumber ?? Infinity;
    const bSet = b.setNumber ?? Infinity;

    if (aSet !== bSet) return aSet - bSet;
    if (aSet === Infinity) return 0;

    if (isRetained(a) !== isRetained(b)) {
      return isRetained(a) ? -1 : 1;
    }

    const aSerial = a.officialSerial ?? Infinity;
    const bSerial = b.officialSerial ?? Infinity;

    if (aSerial !== bSerial) return aSerial - bSerial;

    return (
      (a.player?.name ?? '').localeCompare(
        b.player?.name ?? '', 'en',
        { sensitivity: 'base' },
      ) || a.playerId.localeCompare(b.playerId)
    );
  });
}

export function finalizeAuctionQueue<T extends QueueCandidate>(
  players: readonly T[],
  randomIndex: (max: number) => number = randomInt,
): T[] {
  const ordered = orderAuctionQueue(players);

  let start = 0;

  while (start < ordered.length) {
    const first = ordered[start];

    if (first.setNumber == null || !isRetained(first)) {
      start++;
      continue;
    }

    let end = start + 1;

    while (
      end < ordered.length &&
      ordered[end].setNumber === first.setNumber &&
      isRetained(ordered[end])
    ) {
      end++;
    }

    for (let i = end - 1; i > start; i--) {
      const j = start + randomIndex(i - start + 1);
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }

    start = end;
  }

  return ordered;
}
