import { describe, expect, it, vi } from 'vitest';

import {
  prepareVerificationBootstrap,
} from './verification-bootstrap';

import {
  OneTimeTokenHandoff,
} from './one-time-token-handoff';

const RESET = '/auth/reset-password';
const VERIFY = '/auth/verify-email';
const TOKEN = 'A'.repeat(43);

function createBrowser(
  hash = '#token=' + TOKEN,
  search = '',
) {
  const location = {
    pathname: RESET,
    hash,
    search,
  };

  const history = {
    state: { navigationId: 1 },
    replaceState: vi.fn(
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
    ),
  };

  return { location, history };
}

function getHandoff(
  result: ReturnType<typeof prepareVerificationBootstrap>,
): OneTimeTokenHandoff {
  if (result.kind !== 'READY') {
    throw new Error('Expected safe bootstrap context');
  }

  const provider = result.context.provider as {
    useValue: OneTimeTokenHandoff;
  };

  return provider.useValue;
}

describe('Password recovery bootstrap protection', () => {
  it('cleans a reset link before exposing its provider', () => {
    const browser = createBrowser();

    const result = prepareVerificationBootstrap(browser);

    expect(result.kind).toBe('READY');
    expect(browser.location.pathname).toBe(RESET);
    expect(browser.location.hash).toBe('');
    expect(browser.location.search).toBe('');

    expect(
      getHandoff(result).consume(browser, RESET),
    ).toEqual({
      kind: 'CAPTURED',
      token: TOKEN,
    });
  });

  it('never delivers a reset token to verification', () => {
    const browser = createBrowser();

    const result = prepareVerificationBootstrap(browser);

    expect(
      getHandoff(result).consume(browser, VERIFY),
    ).toEqual({
      kind: 'WRONG_ROUTE',
    });

    expect(
      getHandoff(result).consume(browser, RESET),
    ).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('rejects a reset token after route departure', () => {
    const browser = createBrowser();

    const result = prepareVerificationBootstrap(browser);

    browser.location.pathname = VERIFY;

    expect(
      getHandoff(result).consume(browser, RESET),
    ).toEqual({
      kind: 'WRONG_ROUTE',
    });
  });

  it('supports only one successful consumption', () => {
    const browser = createBrowser();

    const handoff = getHandoff(
      prepareVerificationBootstrap(browser),
    );

    expect(handoff.consume(browser, RESET).kind)
      .toBe('CAPTURED');

    expect(handoff.consume(browser, RESET).kind)
      .toBe('ALREADY_CONSUMED');
  });

  it('preserves missing-token behavior', () => {
    const browser = createBrowser('');

    const result = prepareVerificationBootstrap(browser);

    expect(
      getHandoff(result).consume(browser, RESET),
    ).toEqual({
      kind: 'MISSING',
    });
  });

  it.each([
    '#token=invalid',
    '#token=' + TOKEN + '&extra=1',
    '#unexpected=' + TOKEN,
  ])('cleans malformed reset fragments', hash => {
    const browser = createBrowser(hash);

    const result = prepareVerificationBootstrap(browser);

    expect(browser.location.hash).toBe('');

    expect(
      getHandoff(result).consume(browser, RESET).kind,
    ).not.toBe('CAPTURED');
  });

  it('rejects and cleans query-bearing reset links', () => {
    const browser = createBrowser(
      '#token=' + TOKEN,
      '?unexpected=1',
    );

    const result = prepareVerificationBootstrap(browser);

    expect(browser.location.hash).toBe('');
    expect(browser.location.search).toBe('');

    expect(
      getHandoff(result).consume(browser, RESET).kind,
    ).not.toBe('CAPTURED');
  });

  it('blocks startup when reset cleanup throws', () => {
    const browser = createBrowser();

    browser.history.replaceState.mockImplementation(() => {
      throw new Error('Cleanup failed');
    });

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('blocks startup when cleanup has no effect', () => {
    const browser = createBrowser();

    browser.history.replaceState.mockImplementation(() => {});

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('blocks startup when cleanup changes the route', () => {
    const browser = createBrowser();

    browser.history.replaceState.mockImplementation(() => {
      browser.location.pathname = '/login';
      browser.location.hash = '';
    });

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('permanently discards an unused reset credential', () => {
    const browser = createBrowser();

    const result = prepareVerificationBootstrap(browser);

    if (result.kind !== 'READY') {
      throw new Error('Expected safe bootstrap context');
    }

    result.context.discard();

    expect(
      getHandoff(result).consume(browser, RESET),
    ).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });
});
