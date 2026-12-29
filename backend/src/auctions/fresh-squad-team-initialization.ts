export interface FreshSquadDatasetTeam {
  readonly datasetId: string;
  readonly teamCode: string;
  readonly teamName: string;
}

export interface FreshSquadTeamPlanInput {
  /**
   * Server-resolved, permanently bound dataset identity.
   */
  readonly datasetId: string;

  /**
   * Canonical decimal string from the permanently bound rulebook.
   * This value must never originate from an HTTP request.
   */
  readonly teamPurse: string;

  readonly datasetTeams: readonly FreshSquadDatasetTeam[];
  readonly selectedTeamCodes: readonly string[];
}

export interface FreshSquadTeamPlanEntry {
  readonly teamCode: string;
  readonly teamName: string;
  readonly totalPurse: string;
  readonly remainingPurse: string;
  readonly retentionDeduction: '0.00';
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const DECIMAL_12_2 =
  /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function isCanonicalText(
  value: unknown,
): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim()
  );
}

/**
 * Pure initialization planner.
 *
 * No database connection, writes, floating-point currency
 * arithmetic, retention allocation or auction activation.
 *
 * The transaction service must obtain these inputs from the
 * auction's permanently bound and revalidated snapshots.
 */
export function buildFreshSquadTeamPlan(
  input: FreshSquadTeamPlanInput,
): readonly FreshSquadTeamPlanEntry[] {
  if (
    typeof input.datasetId !== 'string' ||
    !UUID_PATTERN.test(input.datasetId)
  ) {
    throw new Error('Invalid bound Fresh Squad dataset identity');
  }

  if (
    typeof input.teamPurse !== 'string' ||
    !DECIMAL_12_2.test(input.teamPurse) ||
    input.teamPurse === '0.00'
  ) {
    throw new Error('Invalid verified team purse');
  }

  if (!Array.isArray(input.datasetTeams)) {
    throw new Error('Invalid verified dataset team inventory');
  }

  if (
    !Array.isArray(input.selectedTeamCodes) ||
    input.selectedTeamCodes.length < 2
  ) {
    throw new Error('Select at least two valid teams');
  }

  const teams = new Map<string, FreshSquadDatasetTeam>();

  for (const row of input.datasetTeams) {
    if (
      !row ||
      row.datasetId !== input.datasetId ||
      !isCanonicalText(row.teamCode) ||
      !isCanonicalText(row.teamName)
    ) {
      throw new Error('Invalid bound dataset team');
    }

    if (teams.has(row.teamCode)) {
      throw new Error('Duplicate verified dataset team code');
    }

    teams.set(row.teamCode, row);
  }

  const seen = new Set<string>();
  const plan: FreshSquadTeamPlanEntry[] = [];

  for (const teamCode of input.selectedTeamCodes) {
    if (!isCanonicalText(teamCode)) {
      throw new Error('Invalid selected team code');
    }

    if (seen.has(teamCode)) {
      throw new Error('Duplicate selected team');
    }

    seen.add(teamCode);

    const team = teams.get(teamCode);

    if (!team) {
      throw new Error('Team absent from bound dataset');
    }

    plan.push(Object.freeze({
      teamCode: team.teamCode,
      teamName: team.teamName,
      totalPurse: input.teamPurse,
      remainingPurse: input.teamPurse,
      retentionDeduction: '0.00',
    }));
  }

  return Object.freeze(plan);
}
