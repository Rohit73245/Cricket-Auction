interface ReleaseCandidate {
  readonly playerId: string;
  readonly officialRetainedTeamCode: string | null;
  readonly officialSerial: number | null;
  readonly officialSetNumber?: number | null;
  readonly officialSetCode?: string | null;
  readonly historicalTeamCode?: string | null;
  readonly isOfficialAuctionListed?: boolean;
  readonly isEligibleReleasedPlayer?: boolean;
}

export function isEligibleCustomGeneratedRelease(
  player: ReleaseCandidate,
): boolean {
  return (
    player.officialRetainedTeamCode === null &&
    player.isOfficialAuctionListed === false &&
    player.isEligibleReleasedPlayer === true &&
    typeof player.historicalTeamCode === 'string' &&
    player.historicalTeamCode.length > 0 &&
    player.historicalTeamCode === player.historicalTeamCode.trim()
  );
}

export function isScopedCustomGeneratedRelease(
  player: ReleaseCandidate,
  allowed?: ReadonlySet<string>,
): boolean {
  if (!allowed?.has(player.playerId)) return false;

  if (
    !isEligibleCustomGeneratedRelease(player) ||
    player.officialSerial !== null ||
    player.officialSetNumber !== null ||
    player.officialSetCode !== null
  ) {
    throw new Error('Invalid custom retention released player metadata.');
  }

  return true;
}

export function customRetentionGeneratedReleaseIds(
  players: readonly ReleaseCandidate[],
): ReadonlySet<string> {
  const ids = new Set(
    players.filter(isEligibleCustomGeneratedRelease)
      .map(player => player.playerId),
  );

  for (const player of players) {
    isScopedCustomGeneratedRelease(player, ids);
  }

  return ids;
}
