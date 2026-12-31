import { describe, expect, it } from 'vitest';

import {
  verifyFinalReviewReauctionRequestHistory as verify,
  type ReauctionRequestHistoryInput,
} from './fresh-squad-reauction-request-history.policy.js';

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function date(n: number): Date {
  return new Date(1700000000000 + n);
}

function fixture(): ReauctionRequestHistoryInput {
  return {
    auctionId: id(100),
    finalReviewStartedAt: date(90000),
    originalUnsoldPlayerIds: [id(1), id(2)],
    teamIds: [id(10), id(11)],
    rounds: [{
      id: id(20),
      auctionId: id(100),
      status: 'COMPLETED',
      createdAt: date(1000),
      finalizedAt: date(5000),
      completedAt: date(40000),
    }],
    requests: [{
      id: id(30),
      auctionId: id(100),
      roundId: id(20),
      auctionPlayerId: id(1),
      teamId: id(10),
      createdAt: date(2000),
      updatedAt: date(3000),
      withdrawnAt: null,
    }],
  };
}

describe('Final review private request history', () => {
  it('accepts valid historical requests', () => {
    expect(verify(fixture())).toEqual({
      requestCount: 1,
      withdrawnRequestCount: 0,
    });
  });

  it('accepts empty history', () => {
    expect(verify({
      ...fixture(),
      rounds: [],
      requests: [],
    }).requestCount).toBe(0);
  });

  it('preserves withdrawn requests', () => {
    const f = fixture();

    expect(verify({
      ...f,
      requests: [{
        ...f.requests[0],
        withdrawnAt: date(2500),
      }],
    }).withdrawnRequestCount).toBe(1);
  });

  it('preserves requests in cancelled rounds', () => {
    const f = fixture();

    expect(verify({
      ...f,
      rounds: [{
        ...f.rounds[0],
        status: 'CANCELLED',
        finalizedAt: null,
      }],
    }).requestCount).toBe(1);
  });

  it('accepts multiple teams requesting the same player', () => {
    const f = fixture();

    expect(verify({
      ...f,
      requests: [
        ...f.requests,
        {
          ...f.requests[0],
          id: id(31),
          teamId: id(11),
        },
      ],
    }).requestCount).toBe(2);
  });

  it('returns immutable summary', () => {
    expect(Object.isFrozen(verify(fixture()))).toBe(true);
  });

  it.each([
    { id: 'invalid' },
    { auctionId: id(999) },
    { roundId: id(999) },
    { teamId: id(999) },
    { auctionPlayerId: id(999) },
    { createdAt: date(999) },
    { createdAt: date(3001) },
    { updatedAt: date(5001) },
    { updatedAt: date(90001) },
    { withdrawnAt: date(1999) },
    { withdrawnAt: date(3001) },
    { createdAt: new Date(NaN) },
    { updatedAt: new Date(NaN) },
    { withdrawnAt: new Date(NaN) },
  ])('rejects malformed request %j', override => {
    const f = fixture();

    expect(() => verify({
      ...f,
      requests: [{
        ...f.requests[0],
        ...override,
      }],
    })).toThrow('Invalid reauction request history');
  });

  it.each([
    { id: 'invalid' },
    { auctionId: id(999) },
    { status: 'DRAFT' },
    { status: 'FINALIZED' },
    { status: 'ACTIVE' },
    { completedAt: null },
    { completedAt: date(999) },
    { completedAt: date(90001) },
    { finalizedAt: null },
    { finalizedAt: date(999) },
    { finalizedAt: date(40001) },
    { status: 'CANCELLED' },
    { createdAt: new Date(NaN) },
  ])('rejects malformed round %j', override => {
    const f = fixture();

    expect(() => verify({
      ...f,
      rounds: [{
        ...f.rounds[0],
        ...override,
      }],
    })).toThrow('Invalid reauction request history');
  });

  it('rejects duplicate request identity', () => {
    const f = fixture();

    expect(() => verify({
      ...f,
      requests: [
        ...f.requests,
        {
          ...f.requests[0],
          teamId: id(11),
        },
      ],
    })).toThrow('invalid request scope or identity');
  });

  it('rejects duplicate round-team-player request', () => {
    const f = fixture();

    expect(() => verify({
      ...f,
      requests: [
        ...f.requests,
        {
          ...f.requests[0],
          id: id(31),
        },
      ],
    })).toThrow('duplicate private request');
  });

  it('rejects duplicate round identity', () => {
    const f = fixture();

    expect(() => verify({
      ...f,
      rounds: [...f.rounds, f.rounds[0]],
    })).toThrow('invalid round identity');
  });

  it('rejects duplicate team references', () => {
    expect(() => verify({
      ...fixture(),
      teamIds: [id(10), id(10)],
    })).toThrow('invalid or duplicate reference');
  });

  it('rejects duplicate player references', () => {
    expect(() => verify({
      ...fixture(),
      originalUnsoldPlayerIds: [id(1), id(1)],
    })).toThrow('invalid or duplicate reference');
  });

  it('rejects requests changed after cancellation', () => {
    const f = fixture();

    expect(() => verify({
      ...f,
      rounds: [{
        ...f.rounds[0],
        status: 'CANCELLED',
        finalizedAt: null,
        completedAt: date(2500),
      }],
    })).toThrow('invalid request chronology');
  });

  it('rejects orphan requests', () => {
    expect(() => verify({
      ...fixture(),
      rounds: [],
    })).toThrow('invalid request scope or identity');
  });

  it('rejects invalid review cutoff', () => {
    expect(() => verify({
      ...fixture(),
      finalReviewStartedAt: new Date(NaN),
    })).toThrow('invalid timestamp');
  });
});
