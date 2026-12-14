import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  inspectVerificationHistory,
  type VerificationHistoryInput,
} from './verification-history.policy';

const ROUTE = '/auth/verify-email';
const TOKEN = 'A'.repeat(43);
const KEY = 'ɵrouterUrl';

function inspect(
  overrides: Partial<VerificationHistoryInput> = {},
) {
  return inspectVerificationHistory({
    pathname: ROUTE,
    search: '',
    hash: '',
    state: null,
    ...overrides,
  });
}

describe('Verification history policy', () => {
  it('preserves a clean verification entry', () => {
    expect(inspect()).toEqual({
      kind: 'UNCHANGED',
    });
  });

  it.each([
    '#token=' + TOKEN,
    '#token=invalid',
    '#token=%ZZ',
    '#unexpected',
  ])('removes unsafe fragments: %s', hash => {
    expect(inspect({ hash })).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state: null,
    });
  });

  it.each([
    '?token=' + TOKEN,
    '?unexpected=1',
    '?token=%ZZ',
  ])('removes unsafe query strings: %s', search => {
    expect(inspect({ search })).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state: null,
    });
  });

  it('removes query and fragment together', () => {
    expect(inspect({
      search: '?unexpected=1',
      hash: '#token=' + TOKEN,
    })).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state: null,
    });
  });

  it.each([
    ROUTE + ';token=' + TOKEN,
    ROUTE + '/unexpected',
    ROUTE + '(aux:unexpected)',
    ROUTE + '/',
  ])('canonicalizes unsafe paths: %s', pathname => {
    expect(inspect({ pathname })).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state: null,
    });
  });

  it('removes an unsafe alternate Router URL', () => {
    expect(inspect({
      state: {
        navigationId: 7,
        [KEY]: ROUTE + '#token=' + TOKEN,
      },
    })).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state: { navigationId: 7 },
    });
  });

  it('removes an unsafe alternate URL on another route', () => {
    expect(inspect({
      pathname: '/login',
      state: {
        navigationId: 8,
        [KEY]: ROUTE + '?token=' + TOKEN,
      },
    })).toEqual({
      kind: 'SANITIZE',
      url: '/login',
      state: { navigationId: 8 },
    });
  });

  it('removes alternate routing on unsafe verification entries', () => {
    expect(inspect({
      hash: '#token=' + TOKEN,
      state: {
        navigationId: 9,
        [KEY]: '/login',
      },
    })).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state: { navigationId: 9 },
    });
  });

  it('preserves unrelated navigation metadata', () => {
    const state = {
      navigationId: 10,
      source: 'test',
      [KEY]: ROUTE + '#token=' + TOKEN,
    };

    expect(inspect({ state })).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state: {
        navigationId: 10,
        source: 'test',
      },
    });
  });

  it('does not mutate the caller state', () => {
    const state = Object.freeze({
      navigationId: 11,
      [KEY]: ROUTE + '#token=' + TOKEN,
    });

    inspect({ state });

    expect(state[KEY]).toBe(
      ROUTE + '#token=' + TOKEN,
    );
  });

  it('preserves a clean alternate verification URL', () => {
    expect(inspect({
      state: {
        navigationId: 12,
        [KEY]: ROUTE,
      },
    })).toEqual({ kind: 'UNCHANGED' });
  });

  it.each([
    '/',
    '/login',
    '/register',
    '/player-stats',
    '/auth/resend-verification',
    '/auth/verify-email-other',
  ])('preserves unrelated routes: %s', pathname => {
    expect(inspect({
      pathname,
      search: '?view=summary',
      hash: '#details',
      state: { navigationId: 1 },
    })).toEqual({ kind: 'UNCHANGED' });
  });

  it('preserves unrelated alternate URLs', () => {
    expect(inspect({
      pathname: '/login',
      state: {
        [KEY]: '/player-stats?view=summary#details',
      },
    })).toEqual({ kind: 'UNCHANGED' });
  });

  it.each([
    null,
    undefined,
    12,
    false,
    [],
  ])('handles non-record state safely: %s', state => {
    expect(inspect({
      state,
      hash: '#token=' + TOKEN,
    })).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state,
    });
  });

  it('does not retain the test token in sanitized output', () => {
    const result = inspect({
      hash: '#token=' + TOKEN,
      state: {
        navigationId: 13,
        [KEY]: ROUTE + '#token=' + TOKEN,
      },
    });

    expect(JSON.stringify(result))
      .not.toContain(TOKEN);
  });
});

describe('Encoded verification history protection', () => {
  it.each([
    '/%61uth/verify-email',
    '/auth/%76erify-email',
    '/auth/verify%2Demail',
  ])('sanitizes encoded verification path: %s', pathname => {
    expect(
      inspectVerificationHistory({
        pathname,
        search: '',
        hash: '#token=' + TOKEN,
        state: { navigationId: 20 },
      }),
    ).toEqual({
      kind: 'SANITIZE',
      url: ROUTE,
      state: { navigationId: 20 },
    });
  });

  it('removes encoded alternate verification state', () => {
    expect(
      inspectVerificationHistory({
        pathname: '/login',
        search: '',
        hash: '',
        state: {
          navigationId: 21,
          [KEY]: '/auth/%76erify-email#token=' + TOKEN,
        },
      }),
    ).toEqual({
      kind: 'SANITIZE',
      url: '/login',
      state: { navigationId: 21 },
    });
  });
});


describe('Password recovery history protection', () => {
  it('removes unrelated query and fragment from reset route', () => {
    expect(inspect({
      pathname: '/auth/reset-password',
      search: '?view=summary',
      hash: '#details',
      state: { navigationId: 1 },
    })).toEqual({
      kind: 'SANITIZE',
      url: '/auth/reset-password',
      state: { navigationId: 1 },
    });
  });
});
