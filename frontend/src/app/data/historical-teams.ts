import teamData from '../../../../shared/historical-teams.json';

export interface HistoricalTeam {
  name: string;
  short: string;
  color: string;
}

export const HISTORICAL_TEAMS: Record<
  string,
  Record<string, HistoricalTeam[]>
> = teamData;
