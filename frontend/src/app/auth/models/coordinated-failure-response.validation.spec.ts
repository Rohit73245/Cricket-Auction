import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  parseCoordinatedFailureResponse,
} from './auth-response.validation';

describe('coordinated failure response validation', () => {
  it('accepts an exact authoritative failure', () => {
    const result = parseCoordinatedFailureResponse(
      { outcome: 'FAILED', contextRevision: '1' },
      '1',
    );

    expect(result).toEqual({
      outcome: 'FAILED',
      contextRevision: '1',
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it('accepts the maximum supported revision', () => {
    const revision = '9223372036854775807';

    expect(parseCoordinatedFailureResponse(
      { outcome: 'FAILED', contextRevision: revision },
      revision,
    ).contextRevision).toBe(revision);
  });

  it.each([
    'PENDING',
    'SESSION_COMMITTED',
    'ACCOUNT_COMMITTED',
    'REPLAY_REVOKED',
    'ACKNOWLEDGED',
    'RECOVERED',
    'HANDED_OFF',
    'SUPERSEDED',
    'CANCELLED',
    'failed',
    '',
    null,
    true,
  ])('rejects non-failure outcome %s', outcome => {
    expect(() => parseCoordinatedFailureResponse(
      { outcome, contextRevision: '1' },
      '1',
    )).toThrow();
  });

  it.each([
    '0',
    '2',
    '01',
    '-1',
    '1.0',
    '1 ',
    ' 1',
    '9223372036854775808',
    1,
    null,
    undefined,
  ])('rejects invalid or mismatched revision %s', revision => {
    expect(() => parseCoordinatedFailureResponse(
      { outcome: 'FAILED', contextRevision: revision },
      '1',
    )).toThrow();
  });

  it.each([
    '',
    '0',
    '01',
    '-1',
    '9223372036854775808',
  ])('rejects invalid expected revision %s', revision => {
    expect(() => parseCoordinatedFailureResponse(
      { outcome: 'FAILED', contextRevision: revision },
      revision,
    )).toThrow();
  });

  it.each([
    null,
    [],
    {},
    { outcome: 'FAILED' },
    { contextRevision: '1' },
    {
      outcome: 'FAILED',
      contextRevision: '1',
      accessToken: 'unexpected',
    },
    {
      outcome: 'FAILED',
      contextRevision: '1',
      sessionId: 'unexpected',
    },
    {
      outcome: 'FAILED',
      contextRevision: '1',
      operationId: 'unexpected',
    },
  ])('rejects malformed response %#', response => {
    expect(() => parseCoordinatedFailureResponse(
      response,
      '1',
    )).toThrow();
  });
});
