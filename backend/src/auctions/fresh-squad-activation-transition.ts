import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';

export function buildFreshSquadActivationTransition(
  queueMode: unknown,
  firstSetNumber: number | null,
  now: Date,
) {
  if (!Number.isFinite(now.getTime())) {
    throw new Error('Invalid activation timestamp.');
  }

  if (
    queueMode !== 'ALL_PLAYERS' &&
    queueMode !== 'SET_WISE'
  ) {
    throw new Error('Unsupported activation queue mode.');
  }

  const setWise = queueMode === 'SET_WISE';

  if (
    setWise &&
    (
      firstSetNumber === null ||
      !Number.isSafeInteger(firstSetNumber) ||
      firstSetNumber <= 0
    )
  ) {
    throw new Error('Invalid first auction set.');
  }

  return {
    now: new Date(now.getTime()),
    setWise,
    phase: setWise
      ? 'SET_PREPARATION' as const
      : 'BIDDING' as const,
    currentSetNumber: setWise
      ? firstSetNumber
      : null,
    preparationEndsAt: setWise
      ? new Date(now.getTime() + 60_000)
      : null,
    biddingEndsAt: setWise
      ? null
      : new Date(now.getTime() + FRESH_SQUAD_BIDDING_MS),
  };
}
