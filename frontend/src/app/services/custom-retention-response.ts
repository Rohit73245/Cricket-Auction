import type { FreshSquadQueueMode } from './fresh-squad-api';

export type CustomRetentionCurrency = 'INR' | 'USD' | 'VIRTUAL_POINTS';

export interface CustomRetentionFixedBidIncrements {
  readonly mode: 'FIXED';
  readonly increment: string;
}

export interface CustomRetentionBidTier {
  readonly below: string;
  readonly increment: string;
}

export interface CustomRetentionTieredBidIncrements {
  readonly mode: 'TIERED';
  readonly tiers: readonly CustomRetentionBidTier[];
  readonly aboveLastTier: Readonly<{
    readonly mode: 'FIXED';
    readonly increment: string;
  }>;
}

export type CustomRetentionBidIncrements =
  | CustomRetentionFixedBidIncrements
  | CustomRetentionTieredBidIncrements;

export interface CustomRetentionDraftTeam {
  readonly teamCode: string;
  readonly teamName: string;
  readonly logoUrl: string | null;
  readonly teamPurse: string;
}

export interface CustomRetentionDraftPlayer {
  readonly draftPlayerKey: string;
  readonly sourcePlayerId: string | null;
  readonly name: string;
  readonly role: string;
  readonly nationality?: string | null;
  readonly basePrice: string;
  readonly previousTeam: string;
  readonly previousTeamCode: string;
}

export interface CustomRetentionDraftResult {
  readonly auctionId: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly payload: {
    readonly auctionId: string;
    readonly mode: 'CUSTOM';
    readonly format: 'CUSTOM_RETENTION';
    readonly currency: CustomRetentionCurrency;
    readonly teamPurse: string;
    readonly teams: readonly CustomRetentionDraftTeam[];
    readonly previousPlayers: readonly CustomRetentionDraftPlayer[];
  };
}

export interface CustomRetentionDecisionSettings {
  readonly maximumSquadSize: number;
  readonly maximumRetentionSlots: number;
  readonly minimumRetentionPrice: string;
  readonly rtmEnabled: boolean;
  readonly queueMode: FreshSquadQueueMode;
  readonly removedTeamCodes: readonly string[];
  readonly minimumSquadSize?: number;
  readonly bidIncrements?: CustomRetentionBidIncrements;
}

export interface CustomRetentionDecisionConfigReadResult {
  readonly auctionId: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly settings: CustomRetentionDecisionSettings | null;
  readonly teams: readonly {
    readonly teamCode: string;
    readonly ownerUserId: string | null;
    readonly finalized: boolean;
  }[];
}

export interface CustomRetentionTeamDecisionSelection {
  readonly playerKey: string;
  readonly retentionPrice: string;
}

export interface CustomRetentionTeamDecisionReadResult {
  readonly auctionId: string;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly team: CustomRetentionDraftTeam;
  readonly settings: CustomRetentionDecisionSettings | null;
  readonly currency: CustomRetentionCurrency;
  readonly previousPlayers: readonly CustomRetentionDraftPlayer[];
  readonly finalized: boolean;
  readonly selections: readonly CustomRetentionTeamDecisionSelection[];
}

export interface CustomRetentionFinalizeResult {
  readonly auctionId: string;
  readonly initialized: true;
}

export interface CustomRetentionInitializedState {
  readonly auctionId: string;
  readonly name: string;
  readonly format: 'CUSTOM_RETENTION';
  readonly mode: 'CUSTOM';
  readonly status: string;
  readonly phase: string;
  readonly initialized: true;
  readonly draftRevision: number;
  readonly draftDigest: string;
  readonly configurationLockedAt: string;
  readonly queueFinalized: boolean;
  readonly queueFinalizedAt: string | null;
  readonly currency: CustomRetentionCurrency;
  readonly queueMode: FreshSquadQueueMode;
  readonly maximumSquadSize: number;
  readonly minimumSquadSize: number;
  readonly maximumOverseasPlayers: null;
  readonly maximumRetentionSlots: number;
  readonly minimumRetentionPrice: string;
  readonly rtmEnabled: boolean;
  readonly bidIncrements: CustomRetentionBidIncrements;
  readonly teams: readonly {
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
      readonly salary: string;
      readonly purseDeduction: string;
      readonly retentionSlot: number | null;
    }[];
  }[];
  readonly retainedPlayerCount: number;
  readonly releasedPoolCount: number;
}

export function validateCustomRetentionInitialized(
  value: unknown,
  expectedAuctionId: string,
): CustomRetentionInitializedState {
  const row = record(value, 'initialized custom retention state');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    row['format'] !== 'CUSTOM_RETENTION' ||
    row['mode'] !== 'CUSTOM' ||
    row['initialized'] !== true ||
    row['maximumOverseasPlayers'] !== null ||
    typeof row['minimumSquadSize'] !== 'number' ||
    typeof row['queueFinalized'] !== 'boolean' ||
    !Array.isArray(row['teams'])
  ) {
    throw new Error('Invalid Fully Customised Custom Retention initialized state.');
  }
  return value as CustomRetentionInitializedState;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGEST = /^[0-9a-f]{64}$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value as Record<string, unknown>;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && UUID.test(value);
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && DIGEST.test(value);
}

function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL.test(value);
}

export function validateCustomRetentionDraft(
  value: unknown,
  expectedAuctionId?: string,
): CustomRetentionDraftResult {
  const row = record(value, 'Custom Retention draft');
  const payload = record(row['payload'], 'draft payload');
  if (
    !isUuid(row['auctionId']) ||
    (expectedAuctionId !== undefined &&
      row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase()) ||
    typeof row['revision'] !== 'number' ||
    !Number.isSafeInteger(row['revision']) ||
    row['revision'] < 1 ||
    !isDigest(row['contentDigest']) ||
    payload['mode'] !== 'CUSTOM' ||
    payload['format'] !== 'CUSTOM_RETENTION' ||
    !isDecimal(payload['teamPurse']) ||
    !Array.isArray(payload['teams']) ||
    !Array.isArray(payload['previousPlayers'])
  ) {
    throw new Error('Invalid Custom Retention draft response.');
  }

  return value as CustomRetentionDraftResult;
}

export function validateCustomRetentionDecisionConfigRead(
  value: unknown,
  expectedAuctionId: string,
): CustomRetentionDecisionConfigReadResult {
  const row = record(value, 'retention configuration');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    typeof row['draftRevision'] !== 'number' ||
    row['draftRevision'] < 1 ||
    !isDigest(row['draftDigest']) ||
    !Array.isArray(row['teams'])
  ) {
    throw new Error('Invalid Custom Retention configuration response.');
  }

  if (row['settings'] !== null) {
    const settings = record(row['settings'], 'settings');
    if (
      typeof settings['maximumSquadSize'] !== 'number' ||
      typeof settings['maximumRetentionSlots'] !== 'number' ||
      !isDecimal(settings['minimumRetentionPrice']) ||
      typeof settings['rtmEnabled'] !== 'boolean' ||
      (settings['queueMode'] !== 'ALL_PLAYERS' && settings['queueMode'] !== 'SET_WISE') ||
      !Array.isArray(settings['removedTeamCodes'])
    ) {
      throw new Error('Invalid Custom Retention decision settings.');
    }

    if (settings['bidIncrements'] !== undefined) {
      const bi = record(settings['bidIncrements'], 'bidIncrements');
      if (bi['mode'] === 'FIXED') {
        if (!isDecimal(bi['increment'])) {
          throw new Error('Invalid fixed bid increment.');
        }
      } else if (bi['mode'] === 'TIERED') {
        if (!Array.isArray(bi['tiers']) || bi['tiers'].length === 0) {
          throw new Error('Invalid tiered bid increments.');
        }
        const above = record(bi['aboveLastTier'], 'aboveLastTier');
        if (above['mode'] !== 'FIXED' || !isDecimal(above['increment'])) {
          throw new Error('Invalid aboveLastTier increment.');
        }
      } else {
        throw new Error('Unsupported bidIncrements mode.');
      }
    }
  }

  return value as CustomRetentionDecisionConfigReadResult;
}

export function validateCustomRetentionTeamDecisionRead(
  value: unknown,
  expectedAuctionId: string,
  expectedTeamCode: string,
): CustomRetentionTeamDecisionReadResult {
  const row = record(value, 'team decision');
  const team = record(row['team'], 'team');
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
    throw new Error('Invalid Custom Retention team decision response.');
  }
  return value as CustomRetentionTeamDecisionReadResult;
}

export function validateCustomRetentionFinalize(
  value: unknown,
  expectedAuctionId: string,
): CustomRetentionFinalizeResult {
  const row = record(value, 'finalize response');
  if (
    !isUuid(row['auctionId']) ||
    row['auctionId'].toLowerCase() !== expectedAuctionId.toLowerCase() ||
    row['initialized'] !== true
  ) {
    throw new Error('Invalid Custom Retention finalization response.');
  }
  return Object.freeze({
    auctionId: row['auctionId'].toLowerCase(),
    initialized: true as const,
  });
}
