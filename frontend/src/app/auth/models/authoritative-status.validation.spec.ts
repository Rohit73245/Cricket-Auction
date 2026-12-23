import { describe, expect, it } from 'vitest';

import {
  parseAuthoritativeCoordinatedStatusResponse as parse,
  parseCoordinatedFailureResponse,
  parseCoordinatedStatusResponse,
} from './auth-response.validation';

describe('authoritative coordinated status validation', () => {
  const valid = Object.freeze({
    outcome: 'SESSION_COMMITTED',
    contextRevision: '11',
    originalRevision: '10',
  });

  it('returns immutable authoritative revision evidence', () => {
    const result = parse(valid);

    expect(result).toEqual(valid);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('requires original revision evidence', () => {
    expect(() => parse({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '11',
    })).toThrow();
  });

  it.each([
    '0', '', '-1', '01', '+1', '1.0', '1e1',
    ' 1', '1 ', '9223372036854775808',
    null, undefined, 1, 1n, {}, [],
  ])('rejects malformed original revision %#', originalRevision => {
    expect(() => parse({
      ...valid,
      originalRevision,
    })).toThrow();
  });

  it.each([
    '0', '', '-1', '01', '+1', '1.0',
    '9223372036854775808',
    null, undefined, 11, 11n,
  ])('rejects malformed current revision %#', contextRevision => {
    expect(() => parse({
      ...valid,
      contextRevision,
    })).toThrow();
  });

  it('rejects current revision preceding original revision', () => {
    expect(() => parse({
      ...valid,
      contextRevision: '9',
    })).toThrow();
  });

  it.each([
    'PENDING',
    'FAILED',
    'ACCOUNT_COMMITTED',
    'HANDED_OFF',
  ])('accepts canonical unchanged revision evidence: %s', outcome => {
    expect(parse({
      outcome,
      contextRevision: '10',
      originalRevision: '10',
    })).toEqual({
      outcome,
      contextRevision: '10',
      originalRevision: '10',
    });
  });

  it('rejects FAILED status with an advanced revision', () => {
    expect(() => parse({
      ...valid,
      outcome: 'FAILED',
    })).toThrow();
  });

  it.each([
    'ACKNOWLEDGED',
    'REPLAY_REVOKED',
    'RECOVERED',
    'SUPERSEDED',
  ])('preserves recognized status outcome %s', outcome => {
    expect(parse({
      ...valid,
      outcome,
    }).outcome).toBe(outcome);
  });

  it.each([
    'UNKNOWN', 'failed', 'SESSION_COMMITTED ', null,
  ])('rejects unknown outcome %#', outcome => {
    expect(() => parse({
      ...valid,
      outcome,
    })).toThrow();
  });

  it.each([
    { accessToken: 'unexpected' },
    { recoveryCredential: 'unexpected' },
    { operationId: 'unexpected' },
    { sessionId: 'unexpected' },
    { refreshToken: 'unexpected' },
  ])('rejects unexpected response fields %#', extra => {
    expect(() => parse({
      ...valid,
      ...extra,
    })).toThrow();
  });

  it('preserves exact bigint precision', () => {
    expect(parse({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '9223372036854775807',
      originalRevision: '9223372036854775806',
    }).originalRevision).toBe('9223372036854775806');
  });

  it('preserves independent failure-finalization validation', () => {
    const failure = {
      outcome: 'FAILED',
      contextRevision: '10',
    };

    expect(
      parseCoordinatedFailureResponse(failure, '10'),
    ).toEqual(failure);

    expect(() =>
      parseCoordinatedFailureResponse({
        ...failure,
        originalRevision: '10',
      }, '10'),
    ).toThrow();

    expect(() =>
      parseCoordinatedFailureResponse(failure, '11'),
    ).toThrow();

    expect(() => parse(failure)).toThrow();
  });

  it('preserves the existing status parser during integration', () => {
    expect(parseCoordinatedStatusResponse({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '11',
    })).toEqual({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '11',
    });

    expect(() =>
      parseCoordinatedStatusResponse(valid),
    ).toThrow();
  });
});
