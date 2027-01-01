import { describe, expect, it } from 'vitest';
import {
  assertBoundDraftOwnership,
  type DraftTeamOwnership,
  type FinalizedTeamOwnership,
} from './fully-customised-retention-ownership.js';

const A = '10000000-0000-4000-8000-000000000001';
const B = '10000000-0000-4000-8000-000000000002';
const C = '10000000-0000-4000-8000-000000000003';

const configured = ['A', 'B', 'C'];

const ownership: DraftTeamOwnership[] = [
  { teamCode: 'A', ownerUserId: A },
  { teamCode: 'B', ownerUserId: B },
  { teamCode: 'C', ownerUserId: null },
];

const participating: FinalizedTeamOwnership[] = [
  { teamCode: 'A', ownerUserId: A },
  { teamCode: 'B', ownerUserId: B },
];

describe('Fully Customised draft ownership binding', () => {
  it('accepts verified owners and an ownerless removed team', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership, participating, ['C'],
    )).not.toThrow();
  });

  it('accepts all teams when all have authoritative owners', () => {
    expect(() => assertBoundDraftOwnership(
      configured,
      [...ownership.slice(0, 2), {
        teamCode: 'C', ownerUserId: C,
      }],
      [...participating, {
        teamCode: 'C', ownerUserId: C,
      }],
      [],
    )).not.toThrow();
  });

  it('rejects removal of an owned team', () => {
    expect(() => assertBoundDraftOwnership(
      configured,
      [...ownership.slice(0, 2), {
        teamCode: 'C', ownerUserId: C,
      }],
      participating, ['C'],
    )).toThrow();
  });

  it('rejects substituted owners', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership,
      [{ teamCode: 'A', ownerUserId: C }, participating[1]!],
      ['C'],
    )).toThrow();
  });

  it('rejects swapped owners', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership,
      [
        { teamCode: 'A', ownerUserId: B },
        { teamCode: 'B', ownerUserId: A },
      ],
      ['C'],
    )).toThrow();
  });

  it('rejects an ownerless participating team', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership,
      [...participating, { teamCode: 'C', ownerUserId: C }],
      [],
    )).toThrow();
  });

  it('rejects missing authoritative records', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership.slice(0, 2),
      participating, ['C'],
    )).toThrow();
  });

  it('rejects duplicate authoritative records', () => {
    expect(() => assertBoundDraftOwnership(
      configured, [...ownership, ownership[0]!],
      participating, ['C'],
    )).toThrow();
  });

  it('rejects unknown authoritative teams', () => {
    expect(() => assertBoundDraftOwnership(
      configured,
      [...ownership, { teamCode: 'X', ownerUserId: null }],
      participating, ['C'],
    )).toThrow();
  });

  it('rejects duplicate participating teams', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership,
      [...participating, participating[0]!],
      ['C'],
    )).toThrow();
  });

  it('rejects duplicate removed teams', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership, participating, ['C', 'C'],
    )).toThrow();
  });

  it('rejects unknown removed teams', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership, participating, ['X'],
    )).toThrow();
  });

  it('rejects incomplete team disposition', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership, participating, [],
    )).toThrow();
  });

  it('rejects fewer than two participating teams', () => {
    expect(() => assertBoundDraftOwnership(
      configured, ownership, participating.slice(0, 1),
      ['B', 'C'],
    )).toThrow();
  });

  it('rejects invalid owner identifiers', () => {
    expect(() => assertBoundDraftOwnership(
      configured,
      [
        { teamCode: 'A', ownerUserId: 'invalid' },
        ...ownership.slice(1),
      ],
      participating, ['C'],
    )).toThrow();
  });

  it('rejects duplicate configured teams', () => {
    expect(() => assertBoundDraftOwnership(
      ['A', 'A', 'B', 'C'],
      ownership, participating, ['C'],
    )).toThrow();
  });
});
