import { describe, expect, it } from 'vitest';

import {
  parseCoordinatedStatusResponse,
  parseCoordinatedFailureResponse,
} from './auth-response.validation';

describe('authoritative FAILED status validation', () => {
  it.each([
    '1',
    '2',
    '9223372036854775807',
  ])('accepts canonical positive revision %s', contextRevision => {
    const response = {
      outcome: 'FAILED',
      contextRevision,
    };

    const result =
      parseCoordinatedStatusResponse(response);

    expect(result).toEqual(response);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    '0',
    '',
    '-1',
    '01',
    '1.0',
    '1\\n',
    '9223372036854775808',
    1,
    null,
    undefined,
  ])('rejects invalid FAILED revision %#', contextRevision => {
    expect(() => parseCoordinatedStatusResponse({
      outcome: 'FAILED',
      contextRevision,
    })).toThrow();
  });

  it.each([
    'failed',
    'Failed',
    'FAILED ',
    'FAILURE',
    null,
  ])('rejects malformed outcome %#', outcome => {
    expect(() => parseCoordinatedStatusResponse({
      outcome,
      contextRevision: '1',
    })).toThrow();
  });

  it.each([
    { operationId: 'unexpected' },
    { accessToken: 'unexpected' },
    { recoveryCredential: 'unexpected' },
    { sessionId: 'unexpected' },
    { kind: 'EMAIL_LOGIN' },
  ])('rejects additional response fields %#', extra => {
    expect(() => parseCoordinatedStatusResponse({
      outcome: 'FAILED',
      contextRevision: '1',
      ...extra,
    })).toThrow();
  });

  it('preserves the dedicated exact-revision boundary', () => {
    const response = {
      outcome: 'FAILED',
      contextRevision: '2',
    };

    expect(
      parseCoordinatedStatusResponse(response),
    ).toEqual(response);

    expect(() =>
      parseCoordinatedFailureResponse(response, '1'),
    ).toThrow();

    expect(
      parseCoordinatedFailureResponse(response, '2'),
    ).toEqual(response);
  });
});
