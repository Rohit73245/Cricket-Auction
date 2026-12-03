import { describe, it, expect } from 'vitest';
import { AuctionResult } from './auction-results';
import {
  getTeamSquad,
  filterSquad,
  getSquadComposition,
  getOverseasCount,
} from './auction-squad';

function player(
  id: string,
  role = 'BATTER',
  nationality = 'India',
  teamId = 'mi',
  status: AuctionResult['status'] = 'SOLD',
): AuctionResult {
  return {
    id,
    status,
    queueOrder: 1,
    completedAt: '2026-12-03T10:00:00Z',
    basePrice: 3000000,
    soldPrice: status === 'SOLD' ? 3500000 : null,
    player: {
      id,
      name: `Player ${id}`,
      role,
      nationality,
      basePrice: 3000000,
    },
    team: status === 'SOLD' ? {
      id: teamId,
      teamCode: teamId.toUpperCase(),
      teamName: teamId.toUpperCase(),
      totalPurse: 1250000000,
      remainingPurse: 1246500000,
    } : null,
  };
}

const squad = [
  player('1', 'BATTER'),
  player('2', 'BOWLER', 'Australia'),
  player('3', 'ALL_ROUNDER'),
  player('4', 'WICKET_KEEPER', 'England'),
];

describe('Auction squad calculations', () => {
  it('returns only purchased players of the requested team', () => {
    const results = [
      ...squad,
      player('5', 'BATTER', 'India', 'csk'),
      player('6', 'BATTER', 'India', 'mi', 'UNSOLD'),
      player('7', 'BATTER', 'India', 'mi', 'LIVE'),
      player('8', 'BATTER', 'India', 'mi', 'QUEUED'),
    ];

    expect(getTeamSquad(results, 'mi')).toEqual(squad);
  });

  it('returns an empty squad for a team without purchases', () => {
    expect(getTeamSquad(squad, 'rcb')).toEqual([]);
  });

  it('returns all players when no role filter is selected', () => {
    expect(filterSquad(squad, 'ALL')).toEqual(squad);
  });

  it('filters batters', () => {
    expect(filterSquad(squad, 'BATTER')).toEqual([squad[0]]);
  });

  it('filters bowlers', () => {
    expect(filterSquad(squad, 'BOWLER')).toEqual([squad[1]]);
  });

  it('filters all-rounders', () => {
    expect(filterSquad(squad, 'ALL_ROUNDER')).toEqual([squad[2]]);
  });

  it('filters wicketkeepers', () => {
    expect(filterSquad(squad, 'WICKET_KEEPER')).toEqual([squad[3]]);
  });

  it('returns an empty list for an unavailable role', () => {
    expect(filterSquad([squad[0]], 'BOWLER')).toEqual([]);
  });

  it('calculates all four role counts', () => {
    expect(getSquadComposition(squad).map(r => r.count))
      .toEqual([1, 1, 1, 1]);
  });

  it('returns zero role counts for an empty squad', () => {
    expect(getSquadComposition([]).map(r => r.count))
      .toEqual([0, 0, 0, 0]);
  });

  it('updates role counts after another purchase', () => {
    const updated = [...squad, player('9', 'BOWLER')];

    expect(getSquadComposition(updated).map(r => r.count))
      .toEqual([1, 2, 1, 1]);
  });

  it('counts overseas players for IPL', () => {
    expect(getOverseasCount(squad, 'IPL')).toBe(2);
  });

  it('handles nationality casing and whitespace', () => {
    expect(getOverseasCount([
      player('1', 'BATTER', ' india '),
      player('2', 'BOWLER', 'INDIA'),
      player('3', 'BOWLER', 'Australia'),
    ], 'IPL')).toBe(1);
  });

  it('returns zero overseas players for an empty IPL squad', () => {
    expect(getOverseasCount([], 'IPL')).toBe(0);
  });

  it('does not guess overseas status for another league', () => {
    expect(getOverseasCount(squad, 'BBL')).toBeNull();
  });

  it('does not guess overseas status for custom auctions', () => {
    expect(getOverseasCount(squad, null)).toBeNull();
  });

  it('returns unavailable when nationality is missing', () => {
    expect(getOverseasCount([
      player('1', 'BATTER', ''),
    ], 'IPL')).toBeNull();
  });
});
