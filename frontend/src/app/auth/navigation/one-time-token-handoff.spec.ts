import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  OneTimeTokenHandoff,
} from './one-time-token-handoff';

const TOKEN = 'A'.repeat(43);
const OTHER_TOKEN = 'B'.repeat(42) + 'A';
const ROUTE = '/auth/verify-email';

function makeBrowser(
  pathname = ROUTE,
  hash = '#token=' + TOKEN,
  search = '',
) {
  const location = {
    pathname,
    hash,
    search,
  };

  const state = { navigationId: 1 };

  const replaceState = vi.fn(
    (
      _state: unknown,
      _title: string,
      url?: string | URL | null,
    ) => {
      location.pathname = String(url);
      location.hash = '';
      location.search = '';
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

describe('OneTimeTokenHandoff', () => {
  it('captures and removes the token before consumption', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(browser.location.pathname).toBe(ROUTE);
    expect(browser.location.hash).toBe('');
    expect(browser.location.search).toBe('');

    expect(browser.history.replaceState)
      .toHaveBeenCalledExactlyOnceWith(
        browser.history.state,
        '',
        ROUTE,
      );

    expect(handoff.consume(browser)).toEqual({
      kind: 'CAPTURED',
      token: TOKEN,
    });
  });

  it('allows only one consumption', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(handoff.consume(browser).kind)
      .toBe('CAPTURED');

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('does not recapture on repeated initialization', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);
    handoff.initialize(browser);

    expect(browser.history.replaceState)
      .toHaveBeenCalledTimes(1);

    expect(handoff.consume(browser)).toEqual({
      kind: 'CAPTURED',
      token: TOKEN,
    });
  });

  it('rejects consumption before initialization', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    expect(handoff.consume(browser)).toEqual({
      kind: 'MISSING',
    });

    handoff.initialize(browser);

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });

    expect(browser.history.replaceState)
      .not.toHaveBeenCalled();
  });

  it('discards a captured credential permanently', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);
    handoff.discard();

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('cannot initialize after discard', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.discard();
    handoff.initialize(browser);

    expect(browser.history.replaceState)
      .not.toHaveBeenCalled();

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('supports repeated discard safely', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);
    handoff.discard();
    handoff.discard();

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('preserves the missing-token outcome', () => {
    const browser = makeBrowser(ROUTE, '');
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(handoff.consume(browser)).toEqual({
      kind: 'MISSING',
    });

    expect(browser.history.replaceState)
      .not.toHaveBeenCalled();
  });

  it.each([
    '#token=invalid',
    '#token=' + TOKEN + '&extra=1',
    '#token=' + TOKEN + '&token=' + TOKEN,
    '#token=' + TOKEN + '%20',
    '#other=' + TOKEN,
    '#' + TOKEN,
  ])('rejects malformed fragments', hash => {
    const browser = makeBrowser(ROUTE, hash);
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(browser.location.hash).toBe('');

    expect(handoff.consume(browser)).toEqual({
      kind: 'INVALID',
    });
  });

  it('rejects query-bearing verification links', () => {
    const browser = makeBrowser(
      ROUTE,
      '#token=' + TOKEN,
      '?unexpected=1',
    );

    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(browser.location.search).toBe('');
    expect(browser.location.hash).toBe('');

    expect(handoff.consume(browser)).toEqual({
      kind: 'INVALID',
    });
  });

  it.each([
    '/',
    '/login',
    '/register',
    '/player-stats',
    '/auth/reset-password',
    '/auth/verify-email/',
    '/AUTH/verify-email',
  ])('does not capture from unrelated route %s', path => {
    const browser = makeBrowser(path);
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(browser.history.replaceState)
      .not.toHaveBeenCalled();

    expect(handoff.consume(browser)).toEqual({
      kind: 'WRONG_ROUTE',
    });
  });

  it('discards the credential after route departure', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    browser.location.pathname = '/login';

    expect(handoff.consume(browser)).toEqual({
      kind: 'WRONG_ROUTE',
    });

    browser.location.pathname = ROUTE;

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('rejects a newly introduced fragment', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    browser.location.hash = '#token=' + OTHER_TOKEN;

    expect(handoff.consume(browser)).toEqual({
      kind: 'CLEANUP_FAILED',
    });

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('rejects newly introduced query parameters', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    browser.location.search = '?unexpected=1';

    expect(handoff.consume(browser)).toEqual({
      kind: 'CLEANUP_FAILED',
    });
  });

  it('fails closed when history cleanup throws', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    browser.history.replaceState.mockImplementation(
      () => {
        throw new Error('history unavailable');
      },
    );

    handoff.initialize(browser);

    expect(handoff.consume(browser)).toEqual({
      kind: 'CLEANUP_FAILED',
    });
  });

  it('fails closed when cleanup has no effect', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    browser.history.replaceState.mockImplementation(
      () => {},
    );

    handoff.initialize(browser);

    expect(handoff.consume(browser)).toEqual({
      kind: 'CLEANUP_FAILED',
    });
  });

  it('fails closed when location becomes inaccessible', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    Object.defineProperty(
      browser,
      'location',
      {
        get() {
          throw new Error('location unavailable');
        },
      },
    );

    expect(handoff.consume(browser)).toEqual({
      kind: 'CLEANUP_FAILED',
    });
  });

  it('does not expose credentials through serialization', () => {
    const browser = makeBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(JSON.stringify(handoff))
      .not.toContain(TOKEN);

    expect(Object.keys(handoff)).toEqual([]);
  });

  it('isolates independent handoff instances', () => {
    const first = new OneTimeTokenHandoff();
    const second = new OneTimeTokenHandoff();

    const firstBrowser = makeBrowser();

    const secondBrowser = makeBrowser(
      ROUTE,
      '#token=' + OTHER_TOKEN,
    );

    first.initialize(firstBrowser);
    second.initialize(secondBrowser);

    expect(first.consume(firstBrowser)).toEqual({
      kind: 'CAPTURED',
      token: TOKEN,
    });

    expect(second.consume(secondBrowser)).toEqual({
      kind: 'CAPTURED',
      token: OTHER_TOKEN,
    });
  });
});
