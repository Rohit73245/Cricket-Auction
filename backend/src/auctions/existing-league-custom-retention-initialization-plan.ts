import {
  customRetentionGeneratedReleaseIds,
  isEligibleCustomGeneratedRelease,
} from './custom-retention-generated-release.policy.js';

import {
  prepareExistingLeagueRetentionFinancePlan,
  type ExistingLeagueRetentionFinancePlanInput,
} from './existing-league-retention-finance.js';

import {
  parseFreshSquadConfiguration,
} from './fresh-squad-configuration.policy.js';

import type {
  BoundQueueDatasetPlayer,
  FreshSquadPreparedQueuePlayer,
} from './fresh-squad-queue-input.policy.js';

import {
  parseReviewedOfficialSetCorrection,
} from './fresh-squad-official-set-correction.policy.js';

import {
  parseReviewedBowlingEvidence,
} from './fresh-squad-bowling-evidence.policy.js';

import {
  buildFreshSquadAllPlayersPersistencePlan,
} from './fresh-squad-all-players-persistence.policy.js';

import {
  buildFreshSquadQueuePersistencePlan,
} from './fresh-squad-queue-persistence.policy.js';

import {
  planFreshSquadSetQueue,
} from './fresh-squad-set-queue.policy.js';

export type ExistingLeagueCustomRetentionDraftPlanInput =
  Omit<ExistingLeagueRetentionFinancePlanInput, 'eligibility'> & {
    readonly eligibility:
      Omit<
        ExistingLeagueRetentionFinancePlanInput['eligibility'],
        'datasetPlayers'
      > & {
        readonly datasetPlayers: readonly BoundQueueDatasetPlayer[];
      };

    readonly queueMode: 'ALL_PLAYERS' | 'SET_WISE';
    readonly excludedPlayerIds: readonly string[];
  };

function fail(reason: string): never {
  throw new Error(`Invalid custom retention initialization: ${reason}`);
}

function databaseMoney(value: string): string {
  if (!/^(0|[1-9]\d{0,9})\.\d{2}$/.test(value)) {
    fail('monetary value exceeds persistence precision');
  }

  return value;
}

/**
 * Pure initialization plan using verified eligibility, finance,
 * and existing deterministic queue persistence contracts.
 *
 * No authorization, snapshot publication, database mutation,
 * owner assignment or activation occurs in this function.
 */
export function buildExistingLeagueCustomRetentionDraftPlan(
  input: ExistingLeagueCustomRetentionDraftPlanInput,
) {
  const configuration = parseFreshSquadConfiguration({
    selectedTeamCodes: input.eligibility.participatingTeamCodes,
    excludedPlayerIds: input.excludedPlayerIds,
    queueMode: input.queueMode,
  });

  const finance = prepareExistingLeagueRetentionFinancePlan(input);
  const eligible = finance.eligibility;

  const available = [
    ...eligible.releasedByParticipatingTeams,
    ...eligible.releasedByNonParticipatingTeams,
    ...eligible.officialListedWithoutFormerTeam,
  ];

  const availableById = new Map(
    available.map(player => [player.playerId, player]),
  );

  if (availableById.size !== available.length) {
    fail('duplicate available player');
  }

  const excluded = new Set(configuration.excludedPlayerIds);

  for (const playerId of excluded) {
    if (!availableById.has(playerId)) {
      fail('exclusion must reference an available auction player');
    }
  }

  const sourceById = new Map(
    input.eligibility.datasetPlayers.map(player => [
      player.playerId,
      player,
    ]),
  );

  const prepared: readonly FreshSquadPreparedQueuePlayer[] =
    available
      .filter(player => !excluded.has(player.playerId))
      .map(player => {
        const source = sourceById.get(player.playerId);

        if (!source) {
          fail('missing verified auction player');
        }

        if (![
          'BATTER',
          'BOWLER',
          'ALL_ROUNDER',
          'WICKET_KEEPER',
        ].includes(source.role)) {
          fail('invalid verified player role');
        }

        const verifiedBowlingCategory =
          input.queueMode === 'SET_WISE' &&
          source.role === 'BOWLER' &&
          (
            (source.officialRetainedTeamCode !== null || isEligibleCustomGeneratedRelease(source)) ||
            !source.isOfficialAuctionListed
          )
            ? parseReviewedBowlingEvidence(
                source.playerId,
                source.sourceEvidence,
              ).category
            : null;

        const reviewedCorrection =
          input.queueMode === 'SET_WISE'
            ? parseReviewedOfficialSetCorrection(source)
            : null;

        const { sourceEvidence, ...data } = source;

        return Object.freeze({
          ...data,
          basePrice: databaseMoney(player.basePrice),
          priceSource: player.priceSource,
          role: source.role,
          verifiedBowlingCategory,
          ...(reviewedCorrection === null ? {} : {
            sourceEvidence: Object.freeze({
              officialSetCorrection: reviewedCorrection,
            }),
          }),
        });
      });

  if (prepared.length === 0) {
    fail('empty auction pool');
  }

  const queued =
    input.queueMode === 'ALL_PLAYERS'
      ? buildFreshSquadAllPlayersPersistencePlan(
          prepared,
          customRetentionGeneratedReleaseIds(prepared),
        )
      : buildFreshSquadQueuePersistencePlan(
          prepared,
          planFreshSquadSetQueue(
            prepared, undefined, customRetentionGeneratedReleaseIds(prepared),
          ),
          customRetentionGeneratedReleaseIds(prepared),
        );

  if (
    queued.length !== prepared.length ||
    queued.length + excluded.size !== available.length
  ) {
    fail('queue reconciliation');
  }

  const seen = new Set<string>();

  const queuePlayers = queued.map((row, index) => {
    const expected = availableById.get(row.playerId);
    const source = sourceById.get(row.playerId);

    if (
      !expected ||
      !source ||
      excluded.has(row.playerId) ||
      seen.has(row.playerId) ||
      row.basePrice !== expected.basePrice ||
      row.officialSerial !== source.officialSerial ||
      row.queueOrder !== index + 1 ||
      row.status !== 'QUEUED' ||
      row.teamId !== null ||
      row.soldPrice !== null
    ) {
      fail('invalid queue persistence row');
    }

    seen.add(row.playerId);

    return Object.freeze({
      ...row,
      rtmEligibleFormerTeamCode:
        expected.rtmEligibleFormerTeamCode,
    });
  });

  const teamsByCode = new Map(
    input.eligibility.datasetTeams.map(team => [
      team.teamCode,
      team,
    ]),
  );

  const teams = finance.teamPlans.map(team => {
    const source = teamsByCode.get(team.teamCode);

    if (!source) {
      fail('missing verified team');
    }

    return Object.freeze({
      teamCode: team.teamCode,
      teamName: source.teamName,
      totalPurse: databaseMoney(team.finance.startingPurse),
      remainingPurse: databaseMoney(team.finance.remainingPurse),
      retentionDeduction: databaseMoney(team.finance.actualDeduction),
      teamLevelAdjustment:
        databaseMoney(team.finance.teamLevelAdjustment),
      remainingRtmEntitlement:
        team.finance.remainingRtmEntitlement,
    });
  });

  const retainedPlayers = finance.teamPlans.flatMap(team =>
    team.retainedPlayers.map(player => {
      const source = sourceById.get(player.playerId);

      if (
        !source ||
        typeof source.isOverseas !== 'boolean' ||
        source.historicalTeamCode !== team.teamCode ||
        seen.has(player.playerId)
      ) {
        fail('invalid retained persistence row');
      }

      return Object.freeze({
        playerId: player.playerId,
        teamCode: team.teamCode,
        classification: source.classification,
        isOverseas: source.isOverseas,
        salary: databaseMoney(player.salary),
        purseDeduction: databaseMoney(player.salary),
        retentionSlot: null,
      });
    }),
  );

  return Object.freeze({
    datasetId: eligible.datasetId,
    configuration,
    teams: Object.freeze(teams),
    retainedPlayers: Object.freeze(retainedPlayers),
    queue: Object.freeze({
      queueMode: configuration.queueMode,
      playerCount: queuePlayers.length,
      players: Object.freeze(queuePlayers),
    }),
  });
}
