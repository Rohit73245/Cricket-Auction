import { ConflictException } from '@nestjs/common';

export interface DraftTeamOwnership {
  readonly teamCode: string;
  readonly ownerUserId: string | null;
}

export interface FinalizedTeamOwnership {
  readonly teamCode: string;
  readonly ownerUserId: string;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertBoundDraftOwnership(
  configuredTeamCodes: readonly string[],
  authoritativeOwnership: readonly DraftTeamOwnership[],
  participatingTeams: readonly FinalizedTeamOwnership[],
  removedTeamCodes: readonly string[],
): void {
  const reject = (): never => {
    throw new ConflictException(
      'Draft team ownership does not match finalized decisions.',
    );
  };

  const configured = new Set(configuredTeamCodes);

  if (
    configured.size !== configuredTeamCodes.length ||
    configured.size < 2 ||
    configuredTeamCodes.some(
      code => typeof code !== 'string' || !code.trim(),
    )
  ) {
    reject();
  }

  const owners = new Map<string, string | null>();

  for (const row of authoritativeOwnership) {
    if (
      !row ||
      !configured.has(row.teamCode) ||
      owners.has(row.teamCode) ||
      (
        row.ownerUserId !== null &&
        (
          typeof row.ownerUserId !== 'string' ||
          !UUID.test(row.ownerUserId)
        )
      )
    ) {
      reject();
    }

    owners.set(row.teamCode, row.ownerUserId);
  }

  if (owners.size !== configured.size) {
    reject();
  }

  const resolved = new Set<string>();

  for (const team of participatingTeams) {
    if (
      !team ||
      !configured.has(team.teamCode) ||
      resolved.has(team.teamCode) ||
      typeof team.ownerUserId !== 'string' ||
      !UUID.test(team.ownerUserId) ||
      owners.get(team.teamCode) !== team.ownerUserId
    ) {
      reject();
    }

    resolved.add(team.teamCode);
  }

  if (participatingTeams.length < 2) {
    reject();
  }

  for (const code of removedTeamCodes) {
    if (
      !configured.has(code) ||
      resolved.has(code) ||
      owners.get(code) !== null
    ) {
      reject();
    }

    resolved.add(code);
  }

  if (resolved.size !== configured.size) {
    reject();
  }
}
