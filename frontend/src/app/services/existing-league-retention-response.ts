import type { FreshSquadQueueMode } from './fresh-squad-api';

export interface ExistingLeagueRetentionDraftCreated {
  readonly auctionId: string;
  readonly name: string;
  readonly rulebookId: string;
  readonly datasetId: string;
  readonly format: 'CUSTOM_RETENTION';
}

export interface ExistingLeagueRetentionConfiguration {
  readonly selectedTeamCodes: readonly string[];
  readonly excludedPlayerIds: readonly string[];
  readonly queueMode: FreshSquadQueueMode;
}

export interface ExistingLeagueRetentionTeam {
  readonly teamCode: string;
  readonly teamName: string;
}

export interface ExistingLeagueRetentionPlayer {
  readonly playerId: string;
  readonly playerName: string;
  readonly role: string;
  readonly nationality: string;
  readonly classification: string | null;
  readonly isIndianUncapped: boolean | null;
  readonly historicalTeamCode: string | null;
  readonly isEligibleReleasedPlayer: boolean;
  readonly isOfficialAuctionListed: boolean;
  readonly basePrice: string | null;
}

export interface ExistingLeagueRetentionRulebook {
  readonly currency: string;
  readonly teamPurse: string;
  readonly maximumSquadSize: number | null;
  readonly retentionPolicy: unknown;
}

export interface ExistingLeagueRetentionSetupResult {
  readonly auctionId: string;
  readonly name: string;
  readonly revision: number;
  readonly contentDigest: string | null;
  readonly configuration: ExistingLeagueRetentionConfiguration | null;
  readonly rulebookId: string;
  readonly datasetId: string;
  readonly teams: readonly ExistingLeagueRetentionTeam[];
  readonly players: readonly ExistingLeagueRetentionPlayer[];
  readonly rulebook: ExistingLeagueRetentionRulebook;
}

export interface ExistingLeagueRetentionConfigSaveResult {
  readonly auctionId: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly configuration: ExistingLeagueRetentionConfiguration;
}

export interface ExistingLeagueRetentionReadinessTeam {
  readonly teamCode: string;
  readonly ownerUserId: string | null;
  readonly invitationId: string | null;
  readonly invitationStatus: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'STALE' | 'REVOKED' | null;
  readonly recipientId: string | null;
  readonly finalized: boolean;
}

export interface ExistingLeagueRetentionReadinessResult {
  readonly auctionId: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly teams: readonly ExistingLeagueRetentionReadinessTeam[];
  readonly readyToInitialize: boolean;
}

export interface ExistingLeagueRetentionInvitationItem {
  readonly invitationId: string;
  readonly teamCode: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly expiresAt: string;
  readonly status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'STALE' | 'REVOKED';
}

export interface ExistingLeagueRetentionInvitationListResult {
  readonly auctionId: string;
  readonly invitations: readonly ExistingLeagueRetentionInvitationItem[];
}

export interface ExistingLeagueRetentionSelection {
  readonly playerId: string;
  readonly salary: string;
}

export interface ExistingLeagueRetentionTeamDecisionResult {
  readonly auctionId: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly team: ExistingLeagueRetentionTeam;
  readonly previousPlayers: readonly {
    readonly playerId: string;
    readonly playerName: string;
    readonly role: string;
    readonly nationality: string;
    readonly classification: string | null;
    readonly isIndianUncapped: boolean | null;
    readonly isOfficialAuctionListed: boolean;
    readonly isEligibleReleasedPlayer: boolean;
    readonly basePrice: string | null;
    readonly excluded: boolean;
  }[];
  readonly rulebook: ExistingLeagueRetentionRulebook;
  readonly finalized: boolean;
  readonly selections: readonly ExistingLeagueRetentionSelection[];
}

export interface ExistingLeagueRetentionFinalizeResult {
  readonly auctionId: string;
  readonly initialized: true;
}

export interface ExistingLeagueRetentionInitializedTeam {
  readonly id: string;
  readonly teamCode: string;
  readonly teamName: string;
  readonly ownerUserId: string;
  readonly totalPurse: string;
  readonly retentionDeduction: string;
  readonly remainingPurse: string;
  readonly retainedCount: number;
  readonly retainedPlayers: readonly {
    readonly playerId: string;
    readonly playerName: string;
    readonly role: string;
    readonly nationality: string;
    readonly classification: string | null;
    readonly salary: string;
    readonly purseDeduction: string;
    readonly retentionSlot: number | null;
  }[];
}

export interface ExistingLeagueRetentionInitializedState {
  readonly auctionId: string;
  readonly name: string;
  readonly format: 'CUSTOM_RETENTION';
  readonly mode: 'EXISTING_LEAGUE';
  readonly status: string;
  readonly phase: string;
  readonly initialized: true;
  readonly configurationLockedAt: string;
  readonly queueFinalized: boolean;
  readonly queueFinalizedAt: string | null;
  readonly rulebookId: string;
  readonly datasetId: string;
  readonly configuration: ExistingLeagueRetentionConfiguration;
  readonly rulebook: ExistingLeagueRetentionRulebook;
  readonly teams: readonly ExistingLeagueRetentionInitializedTeam[];
  readonly retainedPlayerCount: number;
  readonly releasedPoolCount: number;
}

export interface RetentionQueueFinalizationResult {
  readonly auctionId: string;
  readonly format: 'OFFICIAL_RETENTION' | 'CUSTOM_RETENTION';
  readonly mode: 'EXISTING_LEAGUE' | 'CUSTOM';
  readonly queueMode: FreshSquadQueueMode;
  readonly participatingTeamCount: number;
  readonly retainedPlayerCount: number;
  readonly queuedPlayerCount: number;
  readonly setCount: number;
  readonly queueFinalizedAt: string;
}

export function validateExistingLeagueRetentionInitialized(
  value: unknown,
  expectedAuctionId: string,
): ExistingLeagueRetentionInitializedState {
  const row = record(value, 'initialized Existing League retention state');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    row['format'] !== 'CUSTOM_RETENTION' ||
    row['mode'] !== 'EXISTING_LEAGUE' ||
    row['initialized'] !== true ||
    typeof row['configurationLockedAt'] !== 'string' ||
    typeof row['queueFinalized'] !== 'boolean' ||
    !Array.isArray(row['teams'])
  ) {
    throw new Error('Invalid Existing League Custom Retention initialized state.');
  }
  return value as ExistingLeagueRetentionInitializedState;
}

export function validateRetentionQueueFinalization(
  value: unknown,
  expectedAuctionId: string,
): RetentionQueueFinalizationResult {
  const row = record(value, 'queue finalization result');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    typeof row['queueFinalizedAt'] !== 'string' ||
    typeof row['queuedPlayerCount'] !== 'number'
  ) {
    throw new Error('Invalid queue finalization response.');
  }
  return value as RetentionQueueFinalizationResult;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGEST = /^[0-9a-f]{64}$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

const INVITE_STATUSES = new Set([
  'PENDING',
  'ACCEPTED',
  'EXPIRED',
  'STALE',
  'REVOKED',
]);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value as Record<string, unknown>;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && UUID.test(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && DIGEST.test(value);
}

function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL.test(value);
}

export function validateExistingLeagueRetentionDraftCreated(
  value: unknown,
  expectedName: string,
): ExistingLeagueRetentionDraftCreated {
  const row = record(value, 'Existing League draft');
  if (
    !isUuid(row['auctionId']) ||
    row['name'] !== expectedName.trim() ||
    !isUuid(row['rulebookId']) ||
    !isUuid(row['datasetId']) ||
    row['format'] !== 'CUSTOM_RETENTION'
  ) {
    throw new Error('Invalid Existing League Custom Retention draft response.');
  }
  return row as unknown as ExistingLeagueRetentionDraftCreated;
}

export function validateExistingLeagueRetentionSetup(
  value: unknown,
  expectedAuctionId: string,
): ExistingLeagueRetentionSetupResult {
  const row = record(value, 'Existing League setup');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    !isText(row['name']) ||
    typeof row['revision'] !== 'number' ||
    !Number.isSafeInteger(row['revision']) ||
    row['revision'] < 0 ||
    (row['contentDigest'] !== null && !isDigest(row['contentDigest'])) ||
    !isUuid(row['rulebookId']) ||
    !isUuid(row['datasetId']) ||
    !Array.isArray(row['teams']) ||
    !Array.isArray(row['players'])
  ) {
    throw new Error('Invalid Existing League Custom Retention setup response.');
  }

  const rulebook = record(row['rulebook'], 'rulebook');
  if (
    !isText(rulebook['currency']) ||
    !isDecimal(rulebook['teamPurse']) ||
    (rulebook['maximumSquadSize'] !== null &&
      (typeof rulebook['maximumSquadSize'] !== 'number' ||
        !Number.isSafeInteger(rulebook['maximumSquadSize'])))
  ) {
    throw new Error('Invalid Existing League retention rulebook.');
  }

  if (row['configuration'] !== null) {
    const config = record(row['configuration'], 'configuration');
    if (
      !Array.isArray(config['selectedTeamCodes']) ||
      !Array.isArray(config['excludedPlayerIds']) ||
      (config['queueMode'] !== 'ALL_PLAYERS' && config['queueMode'] !== 'SET_WISE')
    ) {
      throw new Error('Invalid Existing League retention configuration.');
    }
  }

  return value as ExistingLeagueRetentionSetupResult;
}

export function validateExistingLeagueRetentionReadiness(
  value: unknown,
  expectedAuctionId: string,
): ExistingLeagueRetentionReadinessResult {
  const row = record(value, 'readiness');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    typeof row['draftRevision'] !== 'number' ||
    !Number.isSafeInteger(row['draftRevision']) ||
    row['draftRevision'] < 1 ||
    !isDigest(row['draftDigest']) ||
    !Array.isArray(row['teams']) ||
    typeof row['readyToInitialize'] !== 'boolean'
  ) {
    throw new Error('Invalid Existing League readiness response.');
  }

  for (const item of row['teams']) {
    const team = record(item, 'readiness team');
    if (
      !isText(team['teamCode']) ||
      typeof team['finalized'] !== 'boolean' ||
      (team['invitationStatus'] !== null &&
        (typeof team['invitationStatus'] !== 'string' ||
          !INVITE_STATUSES.has(team['invitationStatus'])))
    ) {
      throw new Error('Invalid readiness team entry.');
    }
  }

  return value as ExistingLeagueRetentionReadinessResult;
}

export function validateExistingLeagueRetentionInvitations(
  value: unknown,
  expectedAuctionId: string,
): ExistingLeagueRetentionInvitationListResult {
  const row = record(value, 'invitations');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    !Array.isArray(row['invitations'])
  ) {
    throw new Error('Invalid invitations response.');
  }
  return value as ExistingLeagueRetentionInvitationListResult;
}

export function validateExistingLeagueRetentionTeamDecision(
  value: unknown,
  expectedAuctionId: string,
  expectedTeamCode: string,
): ExistingLeagueRetentionTeamDecisionResult {
  const row = record(value, 'team decision');
  const team = record(row['team'], 'decision team');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    team['teamCode'] !== expectedTeamCode ||
    typeof row['draftRevision'] !== 'number' ||
    !isDigest(row['draftDigest']) ||
    !Array.isArray(row['previousPlayers']) ||
    !Array.isArray(row['selections']) ||
    typeof row['finalized'] !== 'boolean'
  ) {
    throw new Error('Invalid team retention decision response.');
  }
  return value as ExistingLeagueRetentionTeamDecisionResult;
}

export function validateExistingLeagueRetentionFinalize(
  value: unknown,
  expectedAuctionId: string,
): ExistingLeagueRetentionFinalizeResult {
  const row = record(value, 'finalize response');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    row['initialized'] !== true
  ) {
    throw new Error('Invalid Existing League finalization response.');
  }
  return Object.freeze({
    auctionId: row['auctionId'].toLowerCase(),
    initialized: true as const,
  });
}
