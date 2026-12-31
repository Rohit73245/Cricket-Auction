import { FRESH_SQUAD_BIDDING_MS } from './fresh-squad-live-timer.policy.js';
import { ConflictException } from '@nestjs/common';

type RoundStatus =
  | 'DRAFT'
  | 'FINALIZED'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'CANCELLED';

type AttemptStatus =
  | 'QUEUED'
  | 'LIVE'
  | 'SOLD'
  | 'UNSOLD'
  | 'NOT_AUCTIONED';

type Attempt = Readonly<{
  id: string;
  queueOrder: number;
  status: AttemptStatus;
}>;

type ProgressionInput = Readonly<{
  roundStatus: RoundStatus;
  emergencyPaused: boolean;
  totalTeams: number;
  completedTeams: number;
  attempts: readonly Attempt[];
}>;

type ProgressionResult =
  | Readonly<{ action: 'PAUSED' }>
  | Readonly<{ action: 'WAIT_FOR_SETTLEMENT' }>
  | Readonly<{
      action: 'ACTIVATE_NEXT';
      attemptId: string;
      queueOrder: number;
      biddingDurationMs: typeof FRESH_SQUAD_BIDDING_MS;
    }>
  | Readonly<{
      action: 'FINAL_REVIEW_REQUIRED';
      notAuctionedAttemptIds: readonly string[];
    }>
  | Readonly<{ action: 'ROUND_COMPLETE' }>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(reason);
}

/**
 * Pure progression planning only.
 *
 * No database writes, authorization, automatic round start,
 * timer scheduling or auction activation.
 *
 * The caller must hold the parent auction lock and verify
 * the authoritative persisted state.
 */
export function planFreshSquadReauctionProgression(
  input: ProgressionInput,
): ProgressionResult {
  if (
    input.roundStatus !== 'FINALIZED' &&
    input.roundStatus !== 'ACTIVE'
  ) {
    reject('Reauction round cannot progress');
  }

  if (typeof input.emergencyPaused !== 'boolean') {
    reject('Invalid emergency pause state');
  }

  if (
    !Number.isSafeInteger(input.totalTeams) ||
    input.totalTeams < 2 ||
    !Number.isSafeInteger(input.completedTeams) ||
    input.completedTeams < 0 ||
    input.completedTeams > input.totalTeams
  ) {
    reject('Invalid team completion counts');
  }

  if (!Array.isArray(input.attempts) || !input.attempts.length) {
    reject('Finalized reauction queue is empty');
  }

  const ordered = [...input.attempts].sort(
    (a, b) => a.queueOrder - b.queueOrder,
  );

  const ids = new Set<string>();

  let liveCount = 0;
  let unfinishedSeen = false;
  let queuedSeen = false;

  for (let index = 0; index < ordered.length; index++) {
    const attempt = ordered[index];

    if (
      !UUID.test(attempt.id) ||
      ids.has(attempt.id) ||
      !Number.isSafeInteger(attempt.queueOrder) ||
      attempt.queueOrder !== index + 1
    ) {
      reject('Invalid finalized reauction queue identity');
    }

    ids.add(attempt.id);

    if (
      input.roundStatus === 'FINALIZED' &&
      attempt.status !== 'QUEUED'
    ) {
      reject('Unstarted round contains progressed attempts');
    }

    switch (attempt.status) {
      case 'SOLD':
      case 'UNSOLD':
        if (unfinishedSeen) {
          reject('Reauction queue was processed out of order');
        }
        break;

      case 'LIVE':
        if (queuedSeen || liveCount !== 0) {
          reject('Invalid live reauction attempt');
        }

        liveCount++;
        unfinishedSeen = true;
        break;

      case 'QUEUED':
        queuedSeen = true;
        unfinishedSeen = true;
        break;

      case 'NOT_AUCTIONED':
        reject('Unexpected terminal attempt in open round');

      default:
        reject('Unknown reauction attempt status');
    }
  }

  if (input.emergencyPaused) {
    return Object.freeze({ action: 'PAUSED' });
  }

  if (liveCount === 1) {
    return Object.freeze({
      action: 'WAIT_FOR_SETTLEMENT',
    });
  }

  if (input.completedTeams === input.totalTeams) {
    return Object.freeze({
      action: 'FINAL_REVIEW_REQUIRED',
      notAuctionedAttemptIds: Object.freeze(
        ordered
          .filter(attempt => attempt.status === 'QUEUED')
          .map(attempt => attempt.id),
      ),
    });
  }

  const next = ordered.find(
    attempt => attempt.status === 'QUEUED',
  );

  if (!next) {
    return Object.freeze({ action: 'ROUND_COMPLETE' });
  }

  return Object.freeze({
    action: 'ACTIVATE_NEXT',
    attemptId: next.id,
    queueOrder: next.queueOrder,
    biddingDurationMs: FRESH_SQUAD_BIDDING_MS,
  });
}
