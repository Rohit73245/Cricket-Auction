import { exactAuctionMoney } from './shared-auction-rules.js';

export const RTM_WINDOW_MS = 15_000;

export type RtmDecisionPhase =
  | 'FORMER_TEAM_EXERCISE'
  | 'HIGHEST_BIDDER_FINAL_PRICE'
  | 'FORMER_TEAM_MATCH'
  | 'RESOLVED';

export type RtmDecisionOutcome =
  | 'FORMER_TEAM_MATCHED'
  | 'FORMER_TEAM_DECLINED'
  | 'FORMER_TEAM_EXPIRED';

export interface RtmDecisionState {
  readonly auctionId: string;
  readonly auctionPlayerId: string;
  readonly formerTeamId: string;
  readonly highestBidderTeamId: string;
  readonly initialPrice: string;
  readonly currentPrice: string;
  readonly phase: RtmDecisionPhase;
  readonly revision: number;
  readonly openedAtMs: number;
  readonly deadlineAtMs: number | null;
  readonly outcome: RtmDecisionOutcome | null;
  readonly winningTeamId: string | null;
}

type TeamCommand =
  | 'EXERCISE'
  | 'DECLINE'
  | 'KEEP_PRICE'
  | 'RAISE_PRICE'
  | 'MATCH';

export type RtmDecisionCommand =
  | {
      readonly kind: Exclude<TeamCommand, 'RAISE_PRICE'>;
      readonly actorTeamId: string;
      readonly expectedRevision: number;
      readonly nowMs: number;
    }
  | {
      readonly kind: 'RAISE_PRICE';
      readonly actorTeamId: string;
      readonly expectedRevision: number;
      readonly nowMs: number;
      readonly finalPrice: string;
    }
  | {
      readonly kind: 'EXPIRE';
      readonly expectedRevision: number;
      readonly nowMs: number;
    };

export interface RtmDecisionStart {
  readonly auctionId: string;
  readonly auctionPlayerId: string;
  readonly formerTeamId: string;
  readonly highestBidderTeamId: string;
  readonly highestBidPrice: string;
  readonly nowMs: number;
}

/**
 * Internal server-side policy callback.
 * The eventual transaction must supply authoritative bid increment,
 * purse and squad eligibility checks. Never derive it from a request.
 */
export type RtmRaiseValidator = (
  input: Readonly<{
    auctionId: string;
    auctionPlayerId: string;
    highestBidderTeamId: string;
    formerTeamId: string;
    previousPrice: string;
    finalPrice: string;
  }>,
) => void;

function reject(reason: string): never {
  throw new Error(`Invalid RTM decision: ${reason}`);
}

function requireId(value: string): void {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value
  ) {
    reject('invalid identity');
  }
}

function requireTime(value: number): void {
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > Number.MAX_SAFE_INTEGER - RTM_WINDOW_MS
  ) {
    reject('invalid server time');
  }
}

function requirePrice(value: string): bigint {
  const amount = exactAuctionMoney(value);

  if (amount <= 0n) {
    reject('non-positive price');
  }

  return amount;
}

function nextWindow(
  state: RtmDecisionState,
  phase: Exclude<RtmDecisionPhase, 'RESOLVED'>,
  nowMs: number,
  currentPrice = state.currentPrice,
): RtmDecisionState {
  return Object.freeze({
    ...state,
    phase,
    currentPrice,
    revision: state.revision + 1,
    openedAtMs: nowMs,
    deadlineAtMs: nowMs + RTM_WINDOW_MS,
    outcome: null,
    winningTeamId: null,
  });
}

function resolve(
  state: RtmDecisionState,
  outcome: RtmDecisionOutcome,
  nowMs: number,
): RtmDecisionState {
  return Object.freeze({
    ...state,
    phase: 'RESOLVED',
    revision: state.revision + 1,
    openedAtMs: nowMs,
    deadlineAtMs: null,
    outcome,
    winningTeamId:
      outcome === 'FORMER_TEAM_MATCHED'
        ? state.formerTeamId
        : state.highestBidderTeamId,
  });
}

function assertPendingState(state: RtmDecisionState): void {
  requireId(state.auctionId);
  requireId(state.auctionPlayerId);
  requireId(state.formerTeamId);
  requireId(state.highestBidderTeamId);

  if (state.formerTeamId === state.highestBidderTeamId) {
    reject('same former team and highest bidder');
  }

  if (
    !Number.isSafeInteger(state.revision) ||
    state.revision < 0 ||
    state.revision >= Number.MAX_SAFE_INTEGER
  ) {
    reject('invalid revision');
  }

  requireTime(state.openedAtMs);

  if (
    state.phase !== 'FORMER_TEAM_EXERCISE' &&
    state.phase !== 'HIGHEST_BIDDER_FINAL_PRICE' &&
    state.phase !== 'FORMER_TEAM_MATCH'
  ) {
    reject('decision is not pending');
  }

  if (
    state.deadlineAtMs !== state.openedAtMs + RTM_WINDOW_MS ||
    state.outcome !== null ||
    state.winningTeamId !== null
  ) {
    reject('invalid pending state');
  }

  const initial = requirePrice(state.initialPrice);
  const current = requirePrice(state.currentPrice);

  if (
    current < initial ||
    (state.phase !== 'FORMER_TEAM_MATCH' && current !== initial)
  ) {
    reject('invalid price history');
  }
}

/**
 * Only an authorized, eligibility-checked auction transaction may
 * create this state. This function alone does not open a live auction.
 */
export function startRtmDecision(
  input: RtmDecisionStart,
): RtmDecisionState {
  requireId(input.auctionId);
  requireId(input.auctionPlayerId);
  requireId(input.formerTeamId);
  requireId(input.highestBidderTeamId);
  requireTime(input.nowMs);
  requirePrice(input.highestBidPrice);

  if (input.formerTeamId === input.highestBidderTeamId) {
    reject('former team already holds highest bid');
  }

  return Object.freeze({
    auctionId: input.auctionId,
    auctionPlayerId: input.auctionPlayerId,
    formerTeamId: input.formerTeamId,
    highestBidderTeamId: input.highestBidderTeamId,
    initialPrice: input.highestBidPrice,
    currentPrice: input.highestBidPrice,
    phase: 'FORMER_TEAM_EXERCISE',
    revision: 0,
    openedAtMs: input.nowMs,
    deadlineAtMs: input.nowMs + RTM_WINDOW_MS,
    outcome: null,
    winningTeamId: null,
  });
}

/**
 * Pure decision transition. Authorization, parent locking, persistent
 * compare-and-swap, emergency pause and financial settlement belong to
 * the shared auction transaction.
 *
 * A RESOLVED decision is not evidence of a successful player purchase.
 */
export function advanceRtmDecision(
  state: RtmDecisionState,
  command: RtmDecisionCommand,
  validateRaise?: RtmRaiseValidator,
): RtmDecisionState {
  assertPendingState(state);
  requireTime(command.nowMs);

  if (command.expectedRevision !== state.revision) {
    reject('stale or duplicate command');
  }

  if (command.nowMs < state.openedAtMs) {
    reject('server time moved backwards');
  }

  const deadline = state.deadlineAtMs;

  if (deadline === null) {
    reject('missing deadline');
  }

  if (command.kind === 'EXPIRE') {
    if (command.nowMs < deadline) {
      reject('deadline has not arrived');
    }

    if (state.phase === 'HIGHEST_BIDDER_FINAL_PRICE') {
      return nextWindow(
        state,
        'FORMER_TEAM_MATCH',
        command.nowMs,
      );
    }

    return resolve(state, 'FORMER_TEAM_EXPIRED', command.nowMs);
  }

  if (command.nowMs >= deadline) {
    reject('decision window expired');
  }

  requireId(command.actorTeamId);

  if (state.phase === 'FORMER_TEAM_EXERCISE') {
    if (command.actorTeamId !== state.formerTeamId) {
      reject('only former team can exercise RTM');
    }

    if (command.kind === 'EXERCISE') {
      return nextWindow(
        state,
        'HIGHEST_BIDDER_FINAL_PRICE',
        command.nowMs,
      );
    }

    if (command.kind === 'DECLINE') {
      return resolve(
        state,
        'FORMER_TEAM_DECLINED',
        command.nowMs,
      );
    }

    reject('invalid exercise-window action');
  }

  if (state.phase === 'HIGHEST_BIDDER_FINAL_PRICE') {
    if (command.actorTeamId !== state.highestBidderTeamId) {
      reject('only highest bidder can set final price');
    }

    if (command.kind === 'KEEP_PRICE') {
      return nextWindow(
        state,
        'FORMER_TEAM_MATCH',
        command.nowMs,
      );
    }

    if (command.kind === 'RAISE_PRICE') {
      if (
        requirePrice(command.finalPrice) <=
        requirePrice(state.currentPrice)
      ) {
        reject('final price must increase');
      }

      if (!validateRaise) {
        reject('authoritative price validator required');
      }

      validateRaise(Object.freeze({
        auctionId: state.auctionId,
        auctionPlayerId: state.auctionPlayerId,
        highestBidderTeamId: state.highestBidderTeamId,
        formerTeamId: state.formerTeamId,
        previousPrice: state.currentPrice,
        finalPrice: command.finalPrice,
      }));

      return nextWindow(
        state,
        'FORMER_TEAM_MATCH',
        command.nowMs,
        command.finalPrice,
      );
    }

    reject('invalid final-price action');
  }

  if (state.phase === 'FORMER_TEAM_MATCH') {
    if (command.actorTeamId !== state.formerTeamId) {
      reject('only former team can match');
    }

    if (command.kind === 'MATCH') {
      return resolve(
        state,
        'FORMER_TEAM_MATCHED',
        command.nowMs,
      );
    }

    if (command.kind === 'DECLINE') {
      return resolve(
        state,
        'FORMER_TEAM_DECLINED',
        command.nowMs,
      );
    }

    reject('invalid match-window action');
  }

  return reject('unsupported phase');
}
