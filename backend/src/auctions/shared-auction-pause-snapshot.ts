import {
  recoverAuctionEmergencyPause,
  type PersistedAuctionPauseState,
  type PauseRecoveryLivePlayer,
} from './shared-auction-pause-recovery.policy.js';

interface SnapshotPlayer extends PauseRecoveryLivePlayer {
  readonly status: string;
}

/**
 * Internal read-only timer projection.
 *
 * Callers must authorize access and read the auction and
 * players consistently before invoking this function.
 *
 * This function does not grant access or enable routing.
 */
export function projectAuctionPauseSnapshot<
  A extends PersistedAuctionPauseState,
  P extends SnapshotPlayer,
>(
  auction: A,
  players: readonly P[],
  now: Date,
) {
  const livePlayers = players.filter(
    player => player.status === 'LIVE',
  );

  const emergencyPause = recoverAuctionEmergencyPause(
    auction,
    livePlayers,
    now,
  );

  const projectedPlayers = players.map(player => {
    if (
      emergencyPause !== null &&
      player.id === emergencyPause.livePlayerId
    ) {
      return {
        ...player,
        biddingEndsAt: null,
      };
    }

    return { ...player };
  });

  const currentPlayer = projectedPlayers.find(
    player => player.status === 'LIVE',
  ) ?? null;

  return {
    currentPlayer,
    players: projectedPlayers,
    biddingEndsAt: emergencyPause !== null
      ? null
      : currentPlayer?.biddingEndsAt ?? null,
    preparationEndsAt: emergencyPause !== null
      ? null
      : auction.preparationEndsAt,
    emergencyPause,
  };
}
