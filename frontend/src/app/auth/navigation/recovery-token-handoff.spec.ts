import { describe, expect, it, vi } from 'vitest';

import { OneTimeTokenHandoff } from './one-time-token-handoff';

import type {
  OneTimeTokenRoute,
} from '../validation/one-time-token-capture.policy';

const VERIFY = '/auth/verify-email';
const RESET = '/auth/reset-password';
const TOKEN = 'A'.repeat(43);

function createBrowser(
  pathname: string = RESET,
  hash: string = '#token=' + TOKEN,
  search: string = '',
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

describe('Route-bound recovery token handoff', () => {
  it.each([VERIFY, RESET] as OneTimeTokenRoute[])(
    'captures and consumes only on %s',
    route => {
      const browser = createBrowser(route);
      const handoff = new OneTimeTokenHandoff();

      handoff.initialize(browser);

      expect(browser.location.hash).toBe('');
      expect(browser.location.search).toBe('');

      expect(
        browser.history.replaceState,
      ).toHaveBeenCalledWith(
        browser.history.state,
        '',
        route,
      );

      expect(
        handoff.consume(browser, route),
      ).toEqual({
        kind: 'CAPTURED',
        token: TOKEN,
      });

      expect(
        handoff.consume(browser, route),
      ).toEqual({
        kind: 'ALREADY_CONSUMED',
      });
    },
  );

  it('preserves default email verification behavior', () => {
    const browser = createBrowser(VERIFY);
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(handoff.consume(browser)).toEqual({
      kind: 'CAPTURED',
      token: TOKEN,
    });
  });

  it('never exposes a reset token through default verification consumption', () => {
    const browser = createBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(handoff.consume(browser)).toEqual({
      kind: 'WRONG_ROUTE',
    });

    expect(handoff.consume(browser, RESET)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it.each([
    [VERIFY, RESET],
    [RESET, VERIFY],
  ] as [OneTimeTokenRoute, OneTimeTokenRoute][])(
    'rejects a credential moved from %s to %s',
    (original, destination) => {
      const browser = createBrowser(original);
      const handoff = new OneTimeTokenHandoff();

      handoff.initialize(browser);
      browser.location.pathname = destination;

      expect(
        handoff.consume(browser, destination),
      ).toEqual({
        kind: 'WRONG_ROUTE',
      });

      expect(
        handoff.consume(browser, original),
      ).toEqual({
        kind: 'ALREADY_CONSUMED',
      });
    },
  );

  it('rejects a reset token when the browser leaves its original route', () => {
    const browser = createBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);
    browser.location.pathname = '/login';

    expect(handoff.consume(browser, RESET)).toEqual({
      kind: 'WRONG_ROUTE',
    });
  });

  it('does not capture tokens from unrelated routes', () => {
    const browser = createBrowser('/login');
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(
      browser.history.replaceState,
    ).not.toHaveBeenCalled();

    expect(handoff.consume(browser, RESET)).toEqual({
      kind: 'WRONG_ROUTE',
    });
  });

  it.each([
    '',
    '#token=invalid',
    '#token=' + TOKEN + '&extra=1',
  ])('never returns malformed reset credentials', hash => {
    const browser = createBrowser(RESET, hash);
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(
      handoff.consume(browser, RESET).kind,
    ).not.toBe('CAPTURED');
  });

  it('rejects a reset link containing query parameters', () => {
    const browser = createBrowser(
      RESET,
      '#token=' + TOKEN,
      '?unexpected=1',
    );

    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(
      handoff.consume(browser, RESET).kind,
    ).not.toBe('CAPTURED');
  });

  it('fails closed when URL cleanup throws', () => {
    const browser = createBrowser();
    const handoff = new OneTimeTokenHandoff();

    browser.history.replaceState.mockImplementation(() => {
      throw new Error('Cleanup failed');
    });

    handoff.initialize(browser);

    expect(handoff.consume(browser, RESET)).toEqual({
      kind: 'CLEANUP_FAILED',
    });
  });

  it('rejects a fragment added after initial capture', () => {
    const browser = createBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);
    browser.location.hash = '#unexpected';

    expect(handoff.consume(browser, RESET)).toEqual({
      kind: 'CLEANUP_FAILED',
    });
  });

  it('does not capture a second credential after initialization', () => {
    const browser = createBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    browser.location.pathname = VERIFY;
    browser.location.hash = '#token=' + TOKEN;

    handoff.initialize(browser);

    expect(
      handoff.consume(browser, VERIFY),
    ).toEqual({
      kind: 'WRONG_ROUTE',
    });
  });

  it('permanently releases a discarded reset credential', () => {
    const browser = createBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);
    handoff.discard();

    expect(handoff.consume(browser, RESET)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('does not expose retained credentials through serialization', () => {
    const browser = createBrowser();
    const handoff = new OneTimeTokenHandoff();

    handoff.initialize(browser);

    expect(JSON.stringify(handoff)).toBe('{}');
    expect(Object.keys(handoff)).toEqual([]);
  });
});
