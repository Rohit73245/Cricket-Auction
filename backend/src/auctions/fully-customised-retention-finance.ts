import { exactAuctionMoney } from './shared-auction-rules.js';

import {
  calculateCustomRetentionSlots,
} from './custom-retention-slot-policy.js';

import type {
  prepareFullyCustomisedRetentionDraft,
} from './fully-customised-retention-draft.js';

type PreparedDraft =
  ReturnType<typeof prepareFullyCustomisedRetentionDraft>;

type FinanceDraft = Pick<
  PreparedDraft,
  'auctionId' | 'mode' | 'format' |
  'currency' | 'teamPurse' | 'previousPlayers'
> & {
  readonly teams: readonly Pick<
    PreparedDraft['teams'][number],
    'teamCode' | 'teamPurse'
  >[];
};

export interface PricedRetentionSelection {
  readonly playerKey: string;
  readonly teamCode: string;
  readonly retentionPrice: string;
}

export interface CustomRetentionFinanceInput {
  readonly draft: FinanceDraft;
  readonly participatingTeamCodes: readonly string[];
  readonly maximumSquadSize: number;
  readonly maximumRetentionSlots: number;
  readonly minimumRetentionPrice: string;
  readonly rtmEnabled: boolean;
  readonly retentions: readonly PricedRetentionSelection[];
}

function fail(reason: string): never {
  throw new Error(`Invalid custom retention finance: ${reason}`);
}

function money(value: bigint): string {
  if (value < 0n) fail('negative money');

  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

/**
 * Pure financial plan.
 *
 * The caller must supply an integrity-verified auction draft,
 * server-authorized team participation and owner selections.
 *
 * This function does not persist or lock financial allocations.
 */
export function calculateFullyCustomisedRetentionFinance(
  input: CustomRetentionFinanceInput,
) {
  const { draft } = input;

  if (
    !draft ||
    draft.mode !== 'CUSTOM' ||
    draft.format !== 'CUSTOM_RETENTION' ||
    !['INR', 'USD', 'VIRTUAL_POINTS'].includes(draft.currency)
  ) {
    fail('draft identity or currency');
  }

  const purse = exactAuctionMoney(draft.teamPurse);

  const minimum = exactAuctionMoney(
    input.minimumRetentionPrice,
  );

  if (purse <= 0n || minimum <= 0n || minimum > purse) {
    fail('minimum retention price or team purse');
  }

  const configuredTeams = new Set<string>();

  for (const team of draft.teams) {
    if (
      configuredTeams.has(team.teamCode) ||
      exactAuctionMoney(team.teamPurse) !== purse
    ) {
      fail('duplicate team or unequal purse');
    }

    configuredTeams.add(team.teamCode);
  }

  const participating = new Set(
    input.participatingTeamCodes,
  );

  if (
    participating.size < 2 ||
    participating.size !== input.participatingTeamCodes.length
  ) {
    fail('participating teams');
  }

  for (const teamCode of participating) {
    if (!configuredTeams.has(teamCode)) {
      fail('unknown participating team');
    }
  }

  const inventory = new Map<
    string, PreparedDraft['previousPlayers'][number]
  >();

  for (const player of draft.previousPlayers) {
    if (
      inventory.has(player.draftPlayerKey) ||
      !configuredTeams.has(player.previousTeamCode)
    ) {
      fail('previous squad inventory');
    }

    inventory.set(player.draftPlayerKey, player);
  }

  const slots = calculateCustomRetentionSlots({
    rules: {
      mode: 'CUSTOM',
      maximumSquadSize: input.maximumSquadSize,
      maximumRetentionSlots: input.maximumRetentionSlots,
      rtmEnabled: input.rtmEnabled,
    },
    teamCodes: input.participatingTeamCodes,
    previousPlayers: draft.previousPlayers.map(player => ({
      playerKey: player.draftPlayerKey,
      previousTeamCode: player.previousTeamCode,
    })),
    retentions: input.retentions,
  });

  const retained = new Set<string>();

  const amounts = new Map<
    string, Map<string, bigint>
  >();

  for (const code of participating) {
    amounts.set(code, new Map());
  }

  for (const selection of input.retentions) {
    const price = exactAuctionMoney(selection.retentionPrice);

    if (price < minimum) {
      fail('price below host minimum');
    }

    const team = amounts.get(selection.teamCode);

    if (!team || !inventory.has(selection.playerKey)) {
      fail('unknown retention assignment');
    }

    if (retained.has(selection.playerKey)) {
      fail('duplicate retention assignment');
    }

    retained.add(selection.playerKey);
    team.set(selection.playerKey, price);
  }

  const teams = slots.teams.map(team => {
    const prices = amounts.get(team.teamCode);

    if (!prices) fail('missing team financial allocation');

    let deduction = 0n;

    const retainedPlayers = team.retainedPlayerKeys.map(
      playerKey => {
        const player = inventory.get(playerKey);
        const price = prices.get(playerKey);

        if (!player || price === undefined) {
          fail('missing retention price');
        }

        deduction += price;

        if (deduction > purse) {
          fail('insufficient team purse');
        }

        return Object.freeze({
          playerKey,
          previousPrice: player.previousPrice,
          salary: money(price),
          purseDeduction: money(price),
        });
      },
    );

    return Object.freeze({
      teamCode: team.teamCode,
      totalPurse: money(purse),
      retentionDeduction: money(deduction),
      remainingPurse: money(purse - deduction),
      retainedCount: team.retainedCount,
      rtmEntitlementIfFinalized:
        team.rtmEntitlementIfFinalized,
      retainedPlayers: Object.freeze(retainedPlayers),
    });
  });

  const availablePreviousPlayers = draft.previousPlayers
    .filter(player => !retained.has(player.draftPlayerKey))
    .map(player => Object.freeze({
      playerKey: player.draftPlayerKey,
      previousTeamCode: player.previousTeamCode,
      basePrice: player.basePrice,
      formerTeamParticipating: participating.has(
        player.previousTeamCode,
      ),
      rtmEligibleFormerTeamCode:
        input.rtmEnabled &&
        participating.has(player.previousTeamCode)
          ? player.previousTeamCode
          : null,
    }));

  if (
    retained.size + availablePreviousPlayers.length
    !== draft.previousPlayers.length
  ) {
    fail('previous-player reconciliation');
  }

  return Object.freeze({
    auctionId: draft.auctionId,
    currency: draft.currency,
    minimumRetentionPrice: money(minimum),
    teams: Object.freeze(teams),
    availablePreviousPlayers: Object.freeze(
      availablePreviousPlayers,
    ),
  });
}
