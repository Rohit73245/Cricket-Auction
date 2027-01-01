import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  prepareFullyCustomisedRetentionDraft,
} from './fully-customised-retention-draft.js';
import {
  buildBoundCustomRetentionFinalization,
  type FinalizedCustomRetentionSelections,
} from './fully-customised-retention-persistence.js';
import {
  canonicalSnapshotJson,
} from './auction-snapshot-digest.js';

const AUCTION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function fixture() {
  const draft = prepareFullyCustomisedRetentionDraft({
    auctionId: AUCTION,
    currency: 'INR',
    teamPurse: '100000.00',
    teams: [
      { teamCode: 'A', teamName: 'Team A' },
      { teamCode: 'B', teamName: 'Team B' },
      { teamCode: 'C', teamName: 'Team C' },
    ],
    previousPlayers: [
      {
        playerId: 'P1',
        name: 'Synthetic Player A',
        role: 'BATTER',
        previousTeam: 'A',
        previousPrice: '1000.00',
        basePrice: '73.25',
      },
      {
        playerId: 'P2',
        name: 'Synthetic Player B',
        role: 'BOWLER',
        previousTeam: 'B',
        previousPrice: '900.00',
        basePrice: '35.00',
      },
      {
        playerId: 'P3',
        name: 'Synthetic Player C',
        role: 'BATTER',
        previousTeam: 'C',
        previousPrice: '700.00',
        basePrice: '50.00',
      },
    ],
  });

  const payload = {
    auctionId: draft.auctionId,
    mode: draft.mode,
    format: draft.format,
    currency: draft.currency,
    teamPurse: draft.teamPurse,
    teams: draft.teams.map(team => ({
      teamCode: team.teamCode,
      teamName: team.teamName,
      logoUrl: team.logoUrl ?? null,
      teamPurse: team.teamPurse,
    })),
    previousPlayers: draft.previousPlayers,
  };

  const revision = 1;

  const contentDigest = createHash('sha256')
    .update(canonicalSnapshotJson({
      domain: 'cricket-auction:custom-retention-draft:v1',
      schemaVersion: 1,
      auctionId: AUCTION,
      revision,
      payload,
    }))
    .digest('hex');

  const stored = {
    auctionId: AUCTION,
    schemaVersion: 1,
    revision,
    contentDigest,
    payload,
  };

  const decisions: FinalizedCustomRetentionSelections = {
    auctionId: AUCTION,
    draftRevision: revision,
    draftDigest: contentDigest,
    maximumSquadSize: 10,
    maximumRetentionSlots: 3,
    minimumRetentionPrice: '1000.00',
    rtmEnabled: true,
    queueMode: 'ALL_PLAYERS',
    removedTeamCodes: [],
    teams: [
      {
        teamCode: 'A',
        ownerUserId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        revision: 1,
        finalized: true,
        selections: [{
          playerKey: draft.previousPlayers[0]!.draftPlayerKey,
          retentionPrice: '2000.00',
        }],
      },
      {
        teamCode: 'B',
        ownerUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        revision: 1,
        finalized: true,
        selections: [],
      },
      {
        teamCode: 'C',
        ownerUserId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        revision: 1,
        finalized: true,
        selections: [],
      },
    ],
  };

  return { draft, stored, decisions };
}

describe('Fully Customised bound retention finalization', () => {
  it('uses actual retained salaries and preserves available players', () => {
    const f = fixture();

    const plan = buildBoundCustomRetentionFinalization(
      f.stored, AUCTION, f.decisions,
    );

    const team = plan.finance.teams.find(x => x.teamCode === 'A');

    expect(team).toMatchObject({
      totalPurse: '100000.00',
      retentionDeduction: '2000.00',
      remainingPurse: '98000.00',
      retainedCount: 1,
      rtmEntitlementIfFinalized: 2,
    });

    expect(plan.finance.availablePreviousPlayers).toHaveLength(2);
    expect(plan.ownerTeams).toHaveLength(3);
    expect(plan.draftDigest).toBe(f.stored.contentDigest);
  });

  it.each(['revision', 'digest', 'auction'] as const)(
    'rejects mismatched binding: %s',
    field => {
      const f = fixture();

      const override = field === 'revision'
        ? { draftRevision: 2 }
        : field === 'digest'
          ? { draftDigest: '0'.repeat(64) }
          : { auctionId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' };

      expect(() => buildBoundCustomRetentionFinalization(
        f.stored, AUCTION, { ...f.decisions, ...override },
      )).toThrow();
    },
  );

  it.each(['missing', 'duplicate', 'owner', 'unfinalized'] as const)(
    'rejects invalid team decision: %s',
    reason => {
      const f = fixture();
      const teams = [...f.decisions.teams];

      if (reason === 'missing') teams.pop();

      if (reason === 'duplicate') {
        teams[1] = teams[0]!;
      }

      if (reason === 'owner') {
        teams[0] = { ...teams[0]!, ownerUserId: 'invalid' };
      }

      if (reason === 'unfinalized') {
        teams[0] = {
          ...teams[0]!,
          finalized: false,
        } as unknown as typeof teams[number];
      }

      expect(() => buildBoundCustomRetentionFinalization(
        f.stored, AUCTION, { ...f.decisions, teams },
      )).toThrow();
    },
  );

  it('rejects retention of a different previous team player', () => {
    const f = fixture();

    const teams = [...f.decisions.teams];

    teams[0] = {
      ...teams[0]!,
      selections: [{
        playerKey: f.draft.previousPlayers[1]!.draftPlayerKey,
        retentionPrice: '2000.00',
      }],
    };

    expect(() => buildBoundCustomRetentionFinalization(
      f.stored, AUCTION, { ...f.decisions, teams },
    )).toThrow();
  });

  it('rejects a price below the host minimum', () => {
    const f = fixture();

    expect(() => buildBoundCustomRetentionFinalization(
      f.stored, AUCTION, {
        ...f.decisions,
        minimumRetentionPrice: '2500.00',
      },
    )).toThrow();
  });

  it('rejects unrecognized queue mode', () => {
    const f = fixture();

    expect(() => buildBoundCustomRetentionFinalization(
      f.stored, AUCTION, {
        ...f.decisions,
        queueMode: 'INVALID',
      } as unknown as FinalizedCustomRetentionSelections,
    )).toThrow();
  });

  it('rejects a modified stored draft', () => {
    const f = fixture();

    expect(() => buildBoundCustomRetentionFinalization(
      {
        ...f.stored,
        payload: { ...f.stored.payload, teamPurse: '200000.00' },
      },
      AUCTION,
      f.decisions,
    )).toThrow();
  });

  it('releases removed-team players without RTM rights', () => {
    const f = fixture();

    const plan = buildBoundCustomRetentionFinalization(
      f.stored, AUCTION, {
        ...f.decisions,
        removedTeamCodes: ['C'],
        teams: f.decisions.teams.slice(0, 2),
      },
    );

    expect(plan.ownerTeams).toHaveLength(2);
    expect(plan.finance.teams).toHaveLength(2);

    expect(plan.finance.teams.map(x => x.teamCode))
      .not.toContain('C');

    expect(plan.finance.availablePreviousPlayers)
      .toHaveLength(2);

    expect(plan.finance.availablePreviousPlayers)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          playerKey: f.draft.previousPlayers[2]!.draftPlayerKey,
          previousTeamCode: 'C',
          formerTeamParticipating: false,
          rtmEligibleFormerTeamCode: null,
        }),
      ]));
  });

  it.each([
    { codes: ['UNKNOWN'] },
    { codes: ['C', 'C'] },
    { codes: ['A', 'C'] },
    { codes: ['B', 'C'] },
  ])('rejects invalid removed-team partition: $codes', ({ codes }) => {
    const f = fixture();

    expect(() => buildBoundCustomRetentionFinalization(
      f.stored, AUCTION, {
        ...f.decisions,
        removedTeamCodes: codes,
        teams: f.decisions.teams.slice(0, 2),
      },
    )).toThrow();
  });

  it('requires at least two participating teams', () => {
    const f = fixture();

    expect(() => buildBoundCustomRetentionFinalization(
      f.stored, AUCTION, {
        ...f.decisions,
        removedTeamCodes: ['B', 'C'],
        teams: f.decisions.teams.slice(0, 1),
      },
    )).toThrow();
  });

  it('rejects retention of a removed team player', () => {
    const f = fixture();
    const teams = f.decisions.teams.slice(0, 2);

    teams[0] = {
      ...teams[0]!,
      selections: [{
        playerKey: f.draft.previousPlayers[2]!.draftPlayerKey,
        retentionPrice: '2000.00',
      }],
    };

    expect(() => buildBoundCustomRetentionFinalization(
      f.stored, AUCTION, {
        ...f.decisions,
        removedTeamCodes: ['C'],
        teams,
      },
    )).toThrow();
  });
});
