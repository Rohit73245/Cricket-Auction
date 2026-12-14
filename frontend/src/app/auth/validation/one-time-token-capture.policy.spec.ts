import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  captureOneTimeToken,
} from './one-time-token-capture.policy';

import type {
  OneTimeTokenRoute,
} from './one-time-token-capture.policy';

const VERIFY = '/auth/verify-email';
const RESET = '/auth/reset-password';
const TOKEN = 'A'.repeat(43);

function createBrowser(
  pathname: string = VERIFY,
  hash: string = '#token=' + TOKEN,
  search: string = '',
) {
  const location = {
    pathname,
    hash,
    search,
  };

  const state = {
    navigationId: 42,
  };

  const replaceState = vi.fn(
    (
      _state: unknown,
      _unused: string,
      url?: string | URL | null,
    ) => {
      const parsed = new URL(
        String(url),
        'https://example.test',
      );

      location.pathname = parsed.pathname;
      location.search = parsed.search;
      location.hash = parsed.hash;
    },
  );

  return {
    location,
    history: {
      state,
      replaceState,
    },
  };
}

describe('captureOneTimeToken', () => {
  it.each([VERIFY, RESET] as const)(
    'captures and cleans a valid token on %s',
    route => {
      const browser = createBrowser(route);

      expect(
        captureOneTimeToken(browser, route),
      ).toEqual({
        kind: 'CAPTURED',
        token: TOKEN,
      });

      expect(browser.location.hash).toBe('');
      expect(browser.location.search).toBe('');

      expect(
        browser.history.replaceState,
      ).toHaveBeenCalledExactlyOnceWith(
        browser.history.state,
        '',
        route,
      );
    },
  );

  it('preserves existing history state', () => {
    const browser = createBrowser();
    const original = browser.history.state;

    captureOneTimeToken(browser, VERIFY);

    expect(
      browser.history.replaceState.mock.calls[0][0],
    ).toBe(original);
  });

  it('does not recapture a consumed fragment', () => {
    const browser = createBrowser();

    expect(
      captureOneTimeToken(browser, VERIFY).kind,
    ).toBe('CAPTURED');

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'MISSING' });

    expect(
      browser.history.replaceState,
    ).toHaveBeenCalledTimes(1);
  });

  it('does not mutate a clean URL', () => {
    const browser = createBrowser(VERIFY, '');

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'MISSING' });

    expect(
      browser.history.replaceState,
    ).not.toHaveBeenCalled();
  });

  it.each([
    '#',
    '#token=',
    '#token=invalid',
    '#Token=' + TOKEN,
    '#token=' + TOKEN + '&extra=1',
    '#token=' + TOKEN + '&token=' + TOKEN,
    '#token=%41' + TOKEN.slice(1),
    '#other=' + TOKEN,
    '#token=' + 'A'.repeat(42) + 'B',
  ])('rejects and removes invalid fragment %#', hash => {
    const browser = createBrowser(VERIFY, hash);

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'INVALID' });

    expect(browser.location.hash).toBe('');
    expect(
      browser.history.replaceState,
    ).toHaveBeenCalledTimes(1);
  });

  it.each([
    '?token=' + TOKEN,
    '?next=/dashboard',
    '?extra=1',
    '?token=invalid',
  ])('rejects and removes query parameters %#', search => {
    const browser = createBrowser(
      VERIFY,
      '#token=' + TOKEN,
      search,
    );

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'INVALID' });

    expect(browser.location.hash).toBe('');
    expect(browser.location.search).toBe('');
  });

  it('rejects query-only tokens', () => {
    const browser = createBrowser(
      VERIFY,
      '',
      '?token=' + TOKEN,
    );

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'INVALID' });

    expect(browser.location.search).toBe('');
  });

  it.each([
    '/',
    '/login',
    '/register',
    RESET,
    VERIFY + '/',
    VERIFY + '/extra',
  ])('does not capture on unrelated route %s', path => {
    const browser = createBrowser(path);

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'WRONG_ROUTE' });

    expect(
      browser.history.replaceState,
    ).not.toHaveBeenCalled();
  });

  it('rejects unsupported expected routes', () => {
    const browser = createBrowser('/login');

    expect(
      captureOneTimeToken(
        browser,
        '/login' as OneTimeTokenRoute,
      ),
    ).toEqual({ kind: 'WRONG_ROUTE' });

    expect(
      browser.history.replaceState,
    ).not.toHaveBeenCalled();
  });

  it('fails closed if history replacement throws', () => {
    const browser = createBrowser();

    browser.history.replaceState.mockImplementation(
      () => {
        throw new Error('History unavailable');
      },
    );

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'CLEANUP_FAILED' });
  });

  it('fails closed if replacement has no effect', () => {
    const browser = createBrowser();

    browser.history.replaceState.mockImplementation(
      () => {},
    );

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'CLEANUP_FAILED' });
  });

  it('fails closed if query cleanup is incomplete', () => {
    const browser = createBrowser(
      VERIFY,
      '#token=' + TOKEN,
      '?extra=1',
    );

    browser.history.replaceState.mockImplementation(
      () => {
        browser.location.hash = '';
      },
    );

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'CLEANUP_FAILED' });
  });

  it('fails closed if cleanup changes the route', () => {
    const browser = createBrowser();

    browser.history.replaceState.mockImplementation(
      () => {
        browser.location.pathname = '/login';
        browser.location.hash = '';
      },
    );

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'CLEANUP_FAILED' });
  });

  it('fails closed if browser location is inaccessible', () => {
    const browser = createBrowser();

    Object.defineProperty(browser, 'location', {
      get() {
        throw new Error('Location unavailable');
      },
    });

    expect(
      captureOneTimeToken(browser, VERIFY),
    ).toEqual({ kind: 'CLEANUP_FAILED' });
  });
});
