import {
  importFreshSquadPlayerEntries,
} from './custom-retention-previous-squad-import.js';

import {
  buildCustomAuctionDraftPlayerKey,
  prepareFullyCustomisedTeamConfiguration,
} from './fully-customised-retention-draft.js';

import {
  validateCustomRetentionLiveRuleSettings,
} from './custom-retention-live-rules.policy.js';

export interface FullyCustomisedFreshSquadDraftInput {
  readonly auctionId: unknown;
  readonly teams: unknown;
  readonly currency: unknown;
  readonly teamPurse: unknown;
  readonly players: unknown;
  readonly minimumSquadSize: unknown;
  readonly maximumSquadSize: unknown;
  readonly maximumOverseasPlayers?: unknown;
  readonly bidIncrements: unknown;
  readonly queueMode: unknown;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const ALLOWED_FIELDS = new Set([
  'auctionId',
  'teams',
  'currency',
  'teamPurse',
  'players',
  'minimumSquadSize',
  'maximumSquadSize',
  'maximumOverseasPlayers',
  'bidIncrements',
  'queueMode',
]);

/**
 * Validates host-configured Fresh Squad draft data.
 * No database writes, global player identity assignment,
 * retention deductions or auction activation are performed.
 */
export function prepareFullyCustomisedFreshSquadDraft(
  input: FullyCustomisedFreshSquadDraftInput,
) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(key => !ALLOWED_FIELDS.has(key)) ||
    typeof input.auctionId !== 'string' ||
    !UUID.test(input.auctionId)
  ) {
    throw new Error('Invalid Fully Customised Fresh Squad draft');
  }

  if (
    input.queueMode !== 'ALL_PLAYERS' &&
    input.queueMode !== 'SET_WISE'
  ) {
    throw new Error('Invalid custom Fresh Squad queue mode');
  }

  const auctionId = input.auctionId;

  const configuration = prepareFullyCustomisedTeamConfiguration(input);

  const rules = validateCustomRetentionLiveRuleSettings({
    minimumSquadSize: input.minimumSquadSize,
    maximumSquadSize: input.maximumSquadSize,
    maximumOverseasPlayers: input.maximumOverseasPlayers,
    bidIncrements: input.bidIncrements,
  });

  const imported = importFreshSquadPlayerEntries(input.players);

  const players = imported.map(player => {
    const { playerId, ...details } = player;

    return Object.freeze({
      ...details,
      sourcePlayerId: playerId,
      draftPlayerKey: buildCustomAuctionDraftPlayerKey(
        auctionId, playerId, player.name,
      ),
    });
  });

  return Object.freeze({
    auctionId,
    mode: 'CUSTOM' as const,
    format: 'FRESH_SQUAD' as const,
    currency: configuration.currency,
    teamPurse: configuration.teamPurse,
    queueMode: input.queueMode,
    ...rules,
    teams: Object.freeze(
      configuration.teams.map(team => Object.freeze({
        ...team,
        teamPurse: configuration.teamPurse,
      })),
    ),
    players: Object.freeze(players),
  });
}
