import { describe, expect, it } from 'vitest';

import {
  readOptionalRefreshEvidence,
} from './authenticated-session.service.js';

type RequestInput =
  Parameters<typeof readOptionalRefreshEvidence>[0];

const TOKEN = 'synthetic.signed.evidence';
const BEARER = `Bearer ${TOKEN}`;

function request(
  headers: unknown,
  rawHeaders: unknown,
): RequestInput {
  return {
    headers,
    rawHeaders,
  } as unknown as RequestInput;
}

describe('Optional refresh evidence security', () => {
  it('permits cookie-only initial restoration', () => {
    expect(
      readOptionalRefreshEvidence(request({}, [])),
    ).toBeNull();
  });

  it('permits unrelated raw headers during restoration', () => {
    expect(
      readOptionalRefreshEvidence(
        request(
          { cookie: 'synthetic-cookie' },
          ['Cookie', 'synthetic-cookie'],
        ),
      ),
    ).toBeNull();
  });

  it.each([
    'Authorization',
    'authorization',
    'AUTHORIZATION',
    'aUtHoRiZaTiOn',
  ])('accepts a single consistent header name %s', name => {
    expect(
      readOptionalRefreshEvidence(
        request(
          { authorization: BEARER },
          [name, BEARER],
        ),
      ),
    ).toBe(TOKEN);
  });

  it.each([
    '',
    ' ',
    'Bearer',
    'Bearer ',
    'Bearer unexpected',
    'Basic synthetic.signed.evidence',
    'Bearer synthetic.signed.evidence, Bearer another.token.value',
    'Bearer synthetic.signed.evidence extra',
  ])('rejects malformed evidence %#', authorization => {
    expect(() =>
      readOptionalRefreshEvidence(
        request(
          { authorization },
          ['Authorization', authorization],
        ),
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });

  it.each([
    null,
    [],
    [BEARER],
    123,
    true,
    {},
  ])('rejects malformed parsed authorization %#', authorization => {
    expect(() =>
      readOptionalRefreshEvidence(
        request(
          { authorization },
          ['Authorization', BEARER],
        ),
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });

  it.each([
    undefined,
    null,
    {},
    '',
    ['Authorization'],
    ['Authorization', 123],
    [123, BEARER],
  ])('rejects invalid raw header structures %#', rawHeaders => {
    expect(() =>
      readOptionalRefreshEvidence(
        request({}, rawHeaders),
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });

  it('rejects parsed evidence without raw evidence', () => {
    expect(() =>
      readOptionalRefreshEvidence(
        request({ authorization: BEARER }, []),
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });

  it('rejects raw evidence without parsed evidence', () => {
    expect(() =>
      readOptionalRefreshEvidence(
        request({}, ['Authorization', BEARER]),
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });

  it('rejects disagreement between raw and parsed evidence', () => {
    expect(() =>
      readOptionalRefreshEvidence(
        request(
          { authorization: BEARER },
          ['Authorization', 'Bearer another.token.value'],
        ),
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });

  it.each([
    [
      'Authorization', BEARER,
      'Authorization', BEARER,
    ],
    [
      'Authorization', BEARER,
      'authorization', BEARER,
    ],
    [
      'Authorization', BEARER,
      'authorization', 'Bearer another.token.value',
    ],
    [
      'Authorization', '',
      'authorization', BEARER,
    ],
  ])('rejects duplicate authorization headers %#', rawHeaders => {
    expect(() =>
      readOptionalRefreshEvidence(
        request(
          { authorization: BEARER },
          rawHeaders,
        ),
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });

  it('rejects missing parsed headers', () => {
    expect(() =>
      readOptionalRefreshEvidence(
        request(undefined, []),
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });

  it('rejects missing request', () => {
    expect(() =>
      readOptionalRefreshEvidence(
        undefined as unknown as RequestInput,
      ),
    ).toThrow(
      'Invalid authentication credentials.',
    );
  });
});
