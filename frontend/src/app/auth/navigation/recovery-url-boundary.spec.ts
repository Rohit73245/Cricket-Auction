import { describe, expect, it } from 'vitest';

import {
  getProtectedTokenRoute,
  isVerificationRelatedUrl,
} from './verification-url-boundary.policy';

import {
  inspectVerificationHistory,
} from './verification-history.policy';

const VERIFY = '/auth/verify-email';
const RESET = '/auth/reset-password';
const TOKEN = 'A'.repeat(43);

describe('Shared protected token URLs', () => {
  it.each([VERIFY, RESET])(
    'recognizes clean protected route %s',
    route => {
      expect(getProtectedTokenRoute(route)).toBe(route);
      expect(isVerificationRelatedUrl(route)).toBe(true);
    },
  );

  it.each([VERIFY, RESET])(
    'recognizes unsafe URL suffixes on %s',
    route => {
      for (const suffix of [
        '#token=' + TOKEN,
        '?token=' + TOKEN,
        ';token=' + TOKEN,
        '/unexpected',
        '(aux:unexpected)',
        '#%',
      ]) {
        expect(
          getProtectedTokenRoute(route + suffix),
        ).toBe(route);
      }
    },
  );

  it.each([
    '/auth/%72eset-password',
    '/%61uth/reset-password',
    '/auth%2Freset-password',
    '/auth/reset%2Dpassword',
  ])('recognizes encoded reset path %s', path => {
    expect(
      getProtectedTokenRoute(path + '#token=' + TOKEN),
    ).toBe(RESET);
  });

  it.each([
    '/',
    '/login',
    '/register',
    '/auth/forgot-password',
    '/auth/resend-verification',
    '/auth/reset-password-extra',
    '/auth/verify-email-extra',
    '/AUTH/reset-password',
    '/player-stats',
    '/invalid%',
    '',
    null,
    undefined,
    123,
    {},
  ])('preserves unrelated input %s', value => {
    expect(getProtectedTokenRoute(value)).toBeNull();
    expect(isVerificationRelatedUrl(value)).toBe(false);
  });

  it('never returns the credential suffix', () => {
    const result = getProtectedTokenRoute(
      RESET + '#token=' + TOKEN,
    );

    expect(result).toBe(RESET);
    expect(result).not.toContain(TOKEN);
  });
});

describe('Shared protected token history', () => {
  it.each([VERIFY, RESET])(
    'preserves clean protected route %s',
    pathname => {
      expect(inspectVerificationHistory({
        pathname,
        search: '',
        hash: '',
        state: { navigationId: 1 },
      })).toEqual({
        kind: 'UNCHANGED',
      });
    },
  );

  it.each([VERIFY, RESET])(
    'sanitizes fragment-bearing route %s',
    pathname => {
      expect(inspectVerificationHistory({
        pathname,
        search: '',
        hash: '#token=' + TOKEN,
        state: { navigationId: 1 },
      })).toEqual({
        kind: 'SANITIZE',
        url: pathname,
        state: { navigationId: 1 },
      });
    },
  );

  it('sanitizes a reset query', () => {
    expect(inspectVerificationHistory({
      pathname: RESET,
      search: '?token=' + TOKEN,
      hash: '',
      state: null,
    })).toEqual({
      kind: 'SANITIZE',
      url: RESET,
      state: null,
    });
  });

  it('sanitizes an encoded reset path', () => {
    expect(inspectVerificationHistory({
      pathname: '/auth/%72eset-password',
      search: '',
      hash: '#token=' + TOKEN,
      state: null,
    })).toEqual({
      kind: 'SANITIZE',
      url: RESET,
      state: null,
    });
  });

  it.each([VERIFY, RESET])(
    'removes unsafe alternate URL for %s',
    route => {
      expect(inspectVerificationHistory({
        pathname: '/login',
        search: '',
        hash: '',
        state: {
          navigationId: 1,
          custom: 'preserve',
          'ɵrouterUrl': route + '#token=' + TOKEN,
        },
      })).toEqual({
        kind: 'SANITIZE',
        url: '/login',
        state: {
          navigationId: 1,
          custom: 'preserve',
        },
      });
    },
  );

  it('does not switch reset navigation to verification', () => {
    expect(inspectVerificationHistory({
      pathname: RESET,
      search: '',
      hash: '#token=' + TOKEN,
      state: {
        navigationId: 1,
        'ɵrouterUrl': VERIFY,
      },
    })).toEqual({
      kind: 'SANITIZE',
      url: RESET,
      state: { navigationId: 1 },
    });
  });

  it('does not mutate original history metadata', () => {
    const state = Object.freeze({
      navigationId: 1,
      'ɵrouterUrl': RESET + '#token=' + TOKEN,
    });

    inspectVerificationHistory({
      pathname: '/login',
      search: '',
      hash: '',
      state,
    });

    expect(state['ɵrouterUrl']).toBe(
      RESET + '#token=' + TOKEN,
    );
  });
});
