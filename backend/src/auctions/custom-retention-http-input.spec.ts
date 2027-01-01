import { describe, expect, it } from 'vitest';

import {
  parseCreateCustomRetentionDraftRequest,
  parseSaveCustomRetentionDraftRequest,
} from './custom-retention-http-input.js';

function config() {
  return {
    teams: [
      { teamCode: 'A', teamName: 'Team A' },
      { teamCode: 'B', teamName: 'Team B' },
    ],
    teamPurse: '100000.00',
    currency: 'INR',
    previousPlayers: [],
  };
}

function creation() {
  return {
    name: 'Synthetic retention auction',
    visibility: 'PRIVATE',
    configuration: config(),
  };
}

function saving() {
  return {
    expectedRevision: 1,
    configuration: config(),
  };
}

describe('Custom Retention HTTP request boundary', () => {
  it('accepts a valid creation envelope', () => {
    expect(
      parseCreateCustomRetentionDraftRequest(creation())
    ).toEqual(creation());
  });

  it('accepts a revision-bound save envelope', () => {
    expect(
      parseSaveCustomRetentionDraftRequest(saving())
    ).toEqual(saving());
  });

  it.each([null, [], {}])(
    'rejects invalid creation envelope %j',
    input => {
      expect(
        () => parseCreateCustomRetentionDraftRequest(input)
      ).toThrow('Invalid retention draft request.');
    }
  );

  it.each([
    'auctionId',
    'authenticated',
    'hostUserId',
    'ownerUserId',
    'session',
  ])('rejects caller-controlled identity field %s', key => {
    expect(() => parseCreateCustomRetentionDraftRequest({
      ...creation(),
      [key]: 'untrusted',
    })).toThrow('Invalid retention draft request.');
  });

  it.each([
    'auctionId',
    'rulebookId',
    'datasetId',
    'ownerUserId',
  ])('rejects unexpected configuration field %s', key => {
    expect(() => parseCreateCustomRetentionDraftRequest({
      ...creation(),
      configuration: {
        ...config(),
        [key]: 'untrusted',
      },
    })).toThrow('Invalid retention draft request.');
  });

  it.each([
    'draftDigest',
    'hostUserId',
    'auctionId',
  ])('rejects unexpected save field %s', key => {
    expect(() => parseSaveCustomRetentionDraftRequest({
      ...saving(),
      [key]: 'untrusted',
    })).toThrow('Invalid retention draft request.');
  });

  it.each([-1, 1.5, 2147483647, '1', NaN])(
    'rejects invalid revision %j',
    expectedRevision => {
      expect(() => parseSaveCustomRetentionDraftRequest({
        ...saving(),
        expectedRevision,
      })).toThrow('Invalid retention draft request.');
    }
  );

  it('rejects unsupported visibility', () => {
    expect(() => parseCreateCustomRetentionDraftRequest({
      ...creation(),
      visibility: 'UNRESTRICTED',
    })).toThrow('Invalid retention draft request.');
  });

  it('rejects invalid auction names', () => {
    expect(() => parseCreateCustomRetentionDraftRequest({
      ...creation(),
      name: ' ',
    })).toThrow('Invalid retention draft request.');
  });

  it('rejects incomplete configuration', () => {
    const { previousPlayers, ...incomplete } = config();

    expect(() => parseCreateCustomRetentionDraftRequest({
      ...creation(),
      configuration: incomplete,
    })).toThrow('Invalid retention draft request.');
  });

  it('rejects accessor properties at the request boundary', () => {
    const request = creation();

    Object.defineProperty(request, 'name', {
      enumerable: true,
      get() {
        throw new Error('Unexpected getter execution');
      },
    });

    expect(
      () => parseCreateCustomRetentionDraftRequest(request)
    ).toThrow('Invalid retention draft request.');
  });

  it('rejects malformed team and player collections', () => {
    expect(() => parseSaveCustomRetentionDraftRequest({
      ...saving(),
      configuration: {
        ...config(),
        teams: {},
      },
    })).toThrow('Invalid retention draft request.');
  });
});
