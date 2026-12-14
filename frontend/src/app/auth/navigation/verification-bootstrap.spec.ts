import {
  Injector,
} from '@angular/core';

import {
  TestBed,
} from '@angular/core/testing';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  prepareVerificationBootstrap,
  VERIFICATION_TOKEN_HANDOFF,
  type VerificationBootstrapResult,
} from './verification-bootstrap';

const ROUTE = '/auth/verify-email';
const TOKEN = 'A'.repeat(43);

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

function ready(result: VerificationBootstrapResult) {
  if (result.kind !== 'READY') {
    throw new Error('Expected ready bootstrap');
  }

  const injector = Injector.create({
    providers: [result.context.provider],
  });

  return {
    context: result.context,
    handoff: injector.get(
      VERIFICATION_TOKEN_HANDOFF,
    ),
  };
}

describe('Verification bootstrap adapter', () => {
  it('cleans the URL before exposing the provider', () => {
    const browser = makeBrowser();

    const result =
      prepareVerificationBootstrap(browser);

    expect(browser.location.pathname).toBe(ROUTE);
    expect(browser.location.hash).toBe('');
    expect(browser.location.search).toBe('');

    const { handoff } = ready(result);

    expect(handoff.consume(browser)).toEqual({
      kind: 'CAPTURED',
      token: TOKEN,
    });
  });

  it('provides a single-consumption handoff', () => {
    const browser = makeBrowser();

    const { handoff } = ready(
      prepareVerificationBootstrap(browser),
    );

    expect(handoff.consume(browser).kind)
      .toBe('CAPTURED');

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('supports explicit disposal before consumption', () => {
    const browser = makeBrowser();

    const { context, handoff } = ready(
      prepareVerificationBootstrap(browser),
    );

    context.discard();

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('supports idempotent disposal', () => {
    const browser = makeBrowser();

    const { context, handoff } = ready(
      prepareVerificationBootstrap(browser),
    );

    context.discard();
    context.discard();

    expect(handoff.consume(browser)).toEqual({
      kind: 'ALREADY_CONSUMED',
    });
  });

  it('preserves missing-token outcomes', () => {
    const browser = makeBrowser(ROUTE, '');

    const { handoff } = ready(
      prepareVerificationBootstrap(browser),
    );

    expect(handoff.consume(browser)).toEqual({
      kind: 'MISSING',
    });
  });

  it.each([
    '#token=invalid',
    '#token=' + TOKEN + '&extra=1',
    '#token=' + TOKEN + '%20',
    '#other=' + TOKEN,
  ])('cleans malformed fragments', hash => {
    const browser = makeBrowser(ROUTE, hash);

    const { handoff } = ready(
      prepareVerificationBootstrap(browser),
    );

    expect(browser.location.hash).toBe('');

    expect(handoff.consume(browser)).toEqual({
      kind: 'INVALID',
    });
  });

  it('rejects and cleans query-bearing links', () => {
    const browser = makeBrowser(
      ROUTE,
      '#token=' + TOKEN,
      '?unexpected=1',
    );

    const { handoff } = ready(
      prepareVerificationBootstrap(browser),
    );

    expect(browser.location.hash).toBe('');
    expect(browser.location.search).toBe('');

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
  ])('does not modify unrelated route %s', path => {
    const browser = makeBrowser(path);

    const { handoff } = ready(
      prepareVerificationBootstrap(browser),
    );

    expect(browser.location.pathname).toBe(path);

    expect(browser.location.hash)
      .toBe('#token=' + TOKEN);

    expect(browser.history.replaceState)
      .not.toHaveBeenCalled();

    expect(handoff.consume(browser)).toEqual({
      kind: 'WRONG_ROUTE',
    });
  });

  it('fails closed when history cleanup throws', () => {
    const browser = makeBrowser();

    browser.history.replaceState.mockImplementation(
      () => {
        throw new Error('private information');
      },
    );

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('fails closed when cleanup has no effect', () => {
    const browser = makeBrowser();

    browser.history.replaceState.mockImplementation(
      () => {},
    );

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('fails closed when cleanup leaves query parameters', () => {
    const browser = makeBrowser(
      ROUTE,
      '#token=' + TOKEN,
      '?unexpected=1',
    );

    browser.history.replaceState.mockImplementation(
      () => {
        browser.location.hash = '';
      },
    );

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('fails closed when cleanup changes the route', () => {
    const browser = makeBrowser();

    browser.history.replaceState.mockImplementation(
      () => {
        browser.location.pathname = '/login';
        browser.location.hash = '';
      },
    );

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('fails closed when location is inaccessible', () => {
    const browser = makeBrowser();

    Object.defineProperty(
      browser,
      'location',
      {
        get() {
          throw new Error('location unavailable');
        },
      },
    );

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('does not serialize the credential in its context', () => {
    const browser = makeBrowser();

    const result =
      prepareVerificationBootstrap(browser);

    const { context, handoff } = ready(result);

    // Angular InjectionToken metadata is circular.
    // Inspect the credential-bearing object directly.
    expect(JSON.stringify(handoff))
      .not.toContain(TOKEN);

    expect(Object.keys(handoff)).toEqual([]);

    expect(Object.keys(context).sort()).toEqual([
      'discard',
      'provider',
    ]);

    const serialized = JSON.stringify(
      result,
      (key, value) =>
        key === 'provide' &&
        value === VERIFICATION_TOKEN_HANDOFF
          ? 'VERIFICATION_TOKEN_HANDOFF'
          : value,
    );

    expect(serialized).not.toContain(TOKEN);

    // Confirm the credential was actually retained
    // privately before the serialization assertions.
    expect(handoff.consume(browser)).toEqual({
      kind: 'CAPTURED',
      token: TOKEN,
    });
  });

  it('isolates independent bootstrap contexts', () => {
    const firstBrowser = makeBrowser();

    const secondToken = 'B'.repeat(42) + 'A';

    const secondBrowser = makeBrowser(
      ROUTE,
      '#token=' + secondToken,
    );

    const first = ready(
      prepareVerificationBootstrap(firstBrowser),
    );

    const second = ready(
      prepareVerificationBootstrap(secondBrowser),
    );

    expect(first.handoff)
      .not.toBe(second.handoff);

    expect(
      first.handoff.consume(firstBrowser),
    ).toEqual({
      kind: 'CAPTURED',
      token: TOKEN,
    });

    expect(
      second.handoff.consume(secondBrowser),
    ).toEqual({
      kind: 'CAPTURED',
      token: secondToken,
    });
  });

  it('provides an empty safe default without bootstrap context', () => {
    const browser = makeBrowser(ROUTE, '');

    TestBed.configureTestingModule({});

    const handoff = TestBed.inject(
      VERIFICATION_TOKEN_HANDOFF,
    );

    expect(handoff.consume(browser)).toEqual({
      kind: 'MISSING',
    });
  });
});

describe('Initial verification history protection', () => {
  const route = '/auth/verify-email';
  const token = 'A'.repeat(43);
  const key = 'ɵrouterUrl';

  function historyBrowser(
    pathname: string,
    hash: string,
    initialState: unknown,
  ) {
    const location = {
      pathname,
      search: '',
      hash,
    };

    const history = {
      state: initialState,
      replaceState: (
        state: unknown,
        _title: string,
        url: string,
      ) => {
        const parsed = new URL(
          url,
          'https://example.test',
        );

        location.pathname = parsed.pathname;
        location.search = parsed.search;
        location.hash = parsed.hash;
        history.state = state;
      },
    };

    return { location, history };
  }

  it('preserves a valid initial verification link', () => {
    const browser = historyBrowser(
      route,
      '#token=' + token,
      { navigationId: 1 },
    );

    const result =
      prepareVerificationBootstrap(browser);

    expect(result.kind).toBe('READY');
    expect(browser.location.hash).toBe('');
    expect(browser.history.state).toEqual({
      navigationId: 1,
    });
  });

  it('removes an unsafe initial alternate Router URL', () => {
    const browser = historyBrowser(
      route,
      '',
      {
        navigationId: 2,
        [key]: route + '#token=' + token,
      },
    );

    const result =
      prepareVerificationBootstrap(browser);

    expect(result.kind).toBe('READY');

    expect(browser.history.state).toEqual({
      navigationId: 2,
    });

    expect(JSON.stringify(browser.history.state))
      .not.toContain(token);
  });

  it('removes unsafe alternate state on another route', () => {
    const browser = historyBrowser(
      '/login',
      '',
      {
        navigationId: 3,
        [key]: route + '?token=' + token,
      },
    );

    expect(
      prepareVerificationBootstrap(browser).kind,
    ).toBe('READY');

    expect(browser.location.pathname).toBe('/login');

    expect(browser.history.state).toEqual({
      navigationId: 3,
    });
  });

  it('blocks startup when unsafe state cannot be removed', () => {
    const browser = historyBrowser(
      route,
      '',
      {
        [key]: route + '#token=' + token,
      },
    );

    browser.history.replaceState = () => {};

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('blocks startup when history state cannot be read', () => {
    const browser = historyBrowser(
      route,
      '',
      null,
    );

    Object.defineProperty(
      browser.history,
      'state',
      {
        get() {
          throw new Error('History unavailable');
        },
      },
    );

    expect(
      prepareVerificationBootstrap(browser),
    ).toEqual({
      kind: 'UNSAFE_URL',
    });
  });

  it('preserves unrelated initial history metadata', () => {
    const state = {
      navigationId: 4,
      [key]: '/player-stats?view=summary',
    };

    const browser = historyBrowser(
      '/player-stats',
      '#details',
      state,
    );

    expect(
      prepareVerificationBootstrap(browser).kind,
    ).toBe('READY');

    expect(browser.history.state).toEqual(state);
    expect(browser.location.hash).toBe('#details');
  });
});
