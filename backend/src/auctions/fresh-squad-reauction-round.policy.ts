import { ConflictException } from '@nestjs/common';

export type ReauctionRoundState =
  | 'DRAFT'
  | 'FINALIZED'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'CANCELLED';

export type ReauctionRoundAction =
  | 'FINALIZE'
  | 'START'
  | 'COMPLETE'
  | 'CANCEL';

export interface RoundEligibility {
  readonly auctionPlayerId: string;
  readonly eligibleTeamIds: readonly string[];
}

export interface RoundRequest {
  readonly auctionPlayerId: string;
  readonly teamId: string;
  readonly withdrawn: boolean;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reject(reason: string): never {
  throw new ConflictException(reason);
}

function requireId(value: string): void {
  if (typeof value !== 'string' || !UUID.test(value)) {
    reject('Invalid reauction identity');
  }
}

function requireDraft(state: ReauctionRoundState): void {
  if (state !== 'DRAFT') {
    reject('Reauction round is not editable');
  }
}

function eligibilityIndex(
  eligibility: readonly RoundEligibility[],
): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();

  for (const item of eligibility) {
    requireId(item.auctionPlayerId);

    if (index.has(item.auctionPlayerId)) {
      reject('Duplicate eligible player');
    }

    const teams = new Set<string>();

    for (const teamId of item.eligibleTeamIds) {
      requireId(teamId);

      if (teams.has(teamId)) {
        reject('Duplicate eligible team');
      }

      teams.add(teamId);
    }

    if (teams.size === 0) {
      reject('Player has no eligible team');
    }

    index.set(item.auctionPlayerId, teams);
  }

  return index;
}

export function planReauctionRoundTransition(
  state: ReauctionRoundState,
  action: ReauctionRoundAction,
): ReauctionRoundState {
  if (state === 'DRAFT' && action === 'FINALIZE') {
    return 'FINALIZED';
  }

  if (state === 'DRAFT' && action === 'CANCEL') {
    return 'CANCELLED';
  }

  if (state === 'FINALIZED' && action === 'START') {
    return 'ACTIVE';
  }

  if (state === 'ACTIVE' && action === 'COMPLETE') {
    return 'COMPLETED';
  }

  return reject('Invalid reauction round transition');
}

export function planNextReauctionRoundNumber(
  previousRoundNumbers: readonly number[],
): number {
  const ordered = [...previousRoundNumbers].sort((a, b) => a - b);

  for (let i = 0; i < ordered.length; i++) {
    if (!Number.isSafeInteger(ordered[i]) || ordered[i] !== i + 1) {
      reject('Invalid reauction round history');
    }
  }

  if (ordered.length >= 2147483647) {
    reject('Reauction round number exhausted');
  }

  return ordered.length + 1;
}

export function planReauctionRequest(input: {
  readonly state: ReauctionRoundState;
  readonly teamId: string;
  readonly auctionPlayerId: string;
  readonly teamCompleted: boolean;
  readonly existingRequest: RoundRequest | null;
  readonly eligibility: readonly RoundEligibility[];
}): 'CREATE' | 'RESTORE' {
  requireDraft(input.state);
  requireId(input.teamId);
  requireId(input.auctionPlayerId);

  if (input.teamCompleted !== false) {
    reject('Completed team cannot request players');
  }

  const index = eligibilityIndex(input.eligibility);

  if (!index.get(input.auctionPlayerId)?.has(input.teamId)) {
    reject('Team is not eligible to request this player');
  }

  if (input.existingRequest === null) {
    return 'CREATE';
  }

  if (
    input.existingRequest.teamId !== input.teamId ||
    input.existingRequest.auctionPlayerId !== input.auctionPlayerId
  ) {
    reject('Request identity mismatch');
  }

  if (input.existingRequest.withdrawn !== true) {
    reject('Duplicate active request');
  }

  return 'RESTORE';
}

export function planReauctionRequestWithdrawal(input: {
  readonly state: ReauctionRoundState;
  readonly teamId: string;
  readonly request: RoundRequest;
}): 'WITHDRAW' {
  requireDraft(input.state);
  requireId(input.teamId);
  requireId(input.request.auctionPlayerId);

  if (input.request.teamId !== input.teamId) {
    reject('Request belongs to another team');
  }

  if (input.request.withdrawn !== false) {
    reject('Request is already withdrawn');
  }

  return 'WITHDRAW';
}

export function planReauctionQueueFinalization(input: {
  readonly state: ReauctionRoundState;
  readonly selectedPlayerIds: readonly string[];
  readonly eligibility: readonly RoundEligibility[];
}): readonly Readonly<{
  auctionPlayerId: string;
  queueOrder: number;
}>[] {
  requireDraft(input.state);

  const index = eligibilityIndex(input.eligibility);
  const seen = new Set<string>();

  if (input.selectedPlayerIds.length === 0) {
    reject('Reauction queue cannot be empty');
  }

  const queue = input.selectedPlayerIds.map((auctionPlayerId, i) => {
    requireId(auctionPlayerId);

    if (seen.has(auctionPlayerId)) {
      reject('Duplicate selected player');
    }

    if (!index.has(auctionPlayerId)) {
      reject('Selected player is not eligible');
    }

    seen.add(auctionPlayerId);

    return Object.freeze({
      auctionPlayerId,
      queueOrder: i + 1,
    });
  });

  return Object.freeze(queue);
}

export function aggregateReauctionRequests(
  requests: readonly RoundRequest[],
  eligibility: readonly RoundEligibility[],
): readonly Readonly<{
  auctionPlayerId: string;
  requestingTeamIds: readonly string[];
}>[] {
  const index = eligibilityIndex(eligibility);
  const seen = new Set<string>();
  const grouped = new Map<string, Set<string>>();

  for (const request of requests) {
    requireId(request.auctionPlayerId);
    requireId(request.teamId);

    if (typeof request.withdrawn !== 'boolean') {
      reject('Invalid request withdrawal state');
    }

    const key = `${request.auctionPlayerId}:${request.teamId}`;

    if (seen.has(key)) {
      reject('Duplicate persisted request');
    }

    seen.add(key);

    if (
      request.withdrawn ||
      !index.get(request.auctionPlayerId)?.has(request.teamId)
    ) {
      continue;
    }

    const teams = grouped.get(request.auctionPlayerId) ?? new Set<string>();
    teams.add(request.teamId);
    grouped.set(request.auctionPlayerId, teams);
  }

  return Object.freeze(
    [...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([auctionPlayerId, teams]) =>
        Object.freeze({
          auctionPlayerId,
          requestingTeamIds: Object.freeze([...teams].sort()),
        }),
      ),
  );
}

export function assertReauctionRoundCanComplete(input: {
  readonly state: ReauctionRoundState;
  readonly attemptStatuses: readonly string[];
}): void {
  if (input.state !== 'ACTIVE') {
    reject('Reauction round is not active');
  }

  if (input.attemptStatuses.length === 0) {
    reject('Reauction round has no attempts');
  }

  for (const status of input.attemptStatuses) {
    if (
      status !== 'SOLD' &&
      status !== 'UNSOLD' &&
      status !== 'NOT_AUCTIONED'
    ) {
      reject('Reauction round contains unresolved attempts');
    }
  }
}
