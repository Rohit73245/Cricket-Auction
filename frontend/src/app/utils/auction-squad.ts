import { AuctionResult } from './auction-results';

export const SQUAD_ROLES = [
  { value: 'BATTER', label: 'Batters' },
  { value: 'BOWLER', label: 'Bowlers' },
  { value: 'ALL_ROUNDER', label: 'All-rounders' },
  { value: 'WICKET_KEEPER', label: 'Wicketkeepers' },
] as const;

export type SquadRole =
  'ALL' | typeof SQUAD_ROLES[number]['value'];

export function getTeamSquad(
  results: AuctionResult[],
  teamId: string,
): AuctionResult[] {
  return results.filter(
    result =>
      result.status === 'SOLD' &&
      result.team?.id === teamId,
  );
}

export function filterSquad(
  squad: AuctionResult[],
  role: SquadRole,
): AuctionResult[] {
  return role === 'ALL'
    ? squad
    : squad.filter(result => result.player.role === role);
}

export function getSquadComposition(squad: AuctionResult[]) {
  return SQUAD_ROLES.map(role => ({
    ...role,
    count: filterSquad(squad, role.value).length,
  }));
}

export function getOverseasCount(
  squad: AuctionResult[],
  leagueId?: string | null,
): number | null {
  if (leagueId !== 'IPL') return null;

  if (squad.some(result => !result.player.nationality?.trim())) {
    return null;
  }

  return squad.filter(
    result =>
      result.player.nationality.trim().toLowerCase() !== 'india',
  ).length;
}
