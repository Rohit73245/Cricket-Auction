import { HISTORICAL_TEAMS } from './historical-teams';

export interface TeamIdentity {
  name: string;
  short: string;
  color: string;
  logo: string | null;
}

const TEAM_LOGOS: Record<string, string> = {};

export function getTeamIdentity(
  league: string,
  season: string,
  code: string
): TeamIdentity {
  const team = HISTORICAL_TEAMS[league]?.[season]
    ?.find(t => t.short === code);

  return {
    name: team?.name ?? code,
    short: code,
    color: team?.color ?? '#64748b',
    logo: TEAM_LOGOS[`${league}/${season}/${code}`]
      ?? TEAM_LOGOS[`${league}/${code}`]
      ?? null,
  };
}
