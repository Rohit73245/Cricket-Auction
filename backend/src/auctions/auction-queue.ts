export interface QueueCandidate {
  playerId: string;
  setNumber?: number | null;
  officialSerial?: number | null;
  player?: { name: string };
}

export function orderAuctionQueue<T extends QueueCandidate>(
  players: readonly T[],
): T[] {
  return [...players].sort((a, b) => {
    const aSet = a.setNumber ?? Infinity;
    const bSet = b.setNumber ?? Infinity;

    if (aSet !== bSet) return aSet - bSet;

    if (aSet === Infinity) return 0;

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
