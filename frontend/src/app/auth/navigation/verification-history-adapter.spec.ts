import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  sanitizeVerificationHistory,
} from './verification-history-adapter';

const ROUTE = '/auth/verify-email';
const TOKEN = 'A'.repeat(43);
const KEY = 'ɵrouterUrl';

function setup(
  pathname = ROUTE,
  hash = '',
  search = '',
  state: unknown = null,
) {
  const location = {
    pathname,
    hash,
    search,
  };

  const history = {
    state,
    replaceState: vi.fn(
      (nextState: unknown, _title: string, url: string) => {
        const parsed = new URL(
          url,
          'https://example.test',
        );

        location.pathname = parsed.pathname;
        location.search = parsed.search;
        location.hash = parsed.hash;

        history.state = nextState;
      },
    ),
  };

  const browser = { location, history };
  const handoff = { discard: vi.fn() };

  return {
    browser,
    location,
    history,
    handoff,
  };
}

describe('Verification history cleanup adapter', () => {
  it('preserves clean verification history', () => {
    const { browser, handoff, history } = setup();

    expect(
      sanitizeVerificationHistory(browser, handoff),
    ).toEqual({ kind: 'UNCHANGED' });

    expect(handoff.discard).not.toHaveBeenCalled();
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it('removes a verification fragment', () => {
    const { browser, handoff, location, history } =
      setup(ROUTE, '#token=' + TOKEN);

    expect(
      sanitizeVerificationHistory(browser, handoff),
    ).toEqual({
      kind: 'SANITIZED',
      state: null,
    });

    expect(location.hash).toBe('');
    expect(location.pathname).toBe(ROUTE);
    expect(handoff.discard).toHaveBeenCalledTimes(1);

    expect(history.replaceState)
      .toHaveBeenCalledExactlyOnceWith(
        null,
        '',
        ROUTE,
      );
  });

  it('removes verification query parameters', () => {
    const { browser, handoff, location } =
      setup(ROUTE, '', '?token=' + TOKEN);

    expect(
      sanitizeVerificationHistory(browser, handoff).kind,
    ).toBe('SANITIZED');

    expect(location.search).toBe('');
  });

  it('removes unsafe alternate Router state', () => {
    const { browser, handoff, history } = setup(
      ROUTE,
      '',
      '',
      {
        navigationId: 4,
        [KEY]: ROUTE + '#token=' + TOKEN,
      },
    );

    expect(
      sanitizeVerificationHistory(browser, handoff),
    ).toEqual({
      kind: 'SANITIZED',
      state: { navigationId: 4 },
    });

    expect(history.state).toEqual({
      navigationId: 4,
    });
  });

  it('sanitizes original event state separately', () => {
    const { browser, handoff } = setup();

    const eventState = {
      navigationId: 5,
      [KEY]: ROUTE + '#token=' + TOKEN,
    };

    expect(
      sanitizeVerificationHistory(
        browser,
        handoff,
        eventState,
      ),
    ).toEqual({
      kind: 'SANITIZED',
      state: { navigationId: 5 },
    });

    expect(eventState[KEY]).toContain(TOKEN);
  });

  it('cleans unsafe actual history even with a clean event', () => {
    const { browser, handoff, history } = setup(
      ROUTE, '', '', {
        navigationId: 10,
        marker: 'history',
        [KEY]: ROUTE + '#token=' + TOKEN,
      },
    );

    const eventState = {
      navigationId: 20,
      marker: 'event',
    };

    expect(sanitizeVerificationHistory(
      browser, handoff, eventState,
    )).toEqual({
      kind: 'SANITIZED',
      state: eventState,
    });

    expect(history.state).toEqual({
      navigationId: 10,
      marker: 'history',
    });

    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('cleans an unsafe event without overwriting safe history', () => {
    const actual = {
      navigationId: 10,
      marker: 'history',
    };

    const { browser, handoff, history } = setup(
      ROUTE, '', '', actual,
    );

    const eventState = {
      navigationId: 20,
      marker: 'event',
      [KEY]: ROUTE + '#token=' + TOKEN,
    };

    expect(sanitizeVerificationHistory(
      browser, handoff, eventState,
    )).toEqual({
      kind: 'SANITIZED',
      state: {
        navigationId: 20,
        marker: 'event',
      },
    });

    expect(history.state).toBe(actual);
    expect(history.replaceState).not.toHaveBeenCalled();
    expect(eventState[KEY]).toContain(TOKEN);
  });

  it('sanitizes both unsafe states independently', () => {
    const { browser, handoff, history } = setup(
      ROUTE, '', '', {
        navigationId: 10,
        marker: 'history',
        [KEY]: ROUTE + '?token=' + TOKEN,
      },
    );

    const eventState = {
      navigationId: 20,
      marker: 'event',
      [KEY]: ROUTE + '#token=' + TOKEN,
    };

    expect(sanitizeVerificationHistory(
      browser, handoff, eventState,
    )).toEqual({
      kind: 'SANITIZED',
      state: {
        navigationId: 20,
        marker: 'event',
      },
    });

    expect(history.state).toEqual({
      navigationId: 10,
      marker: 'history',
    });

    expect(history.replaceState).toHaveBeenCalledTimes(1);
    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('preserves separate metadata when cleaning the current URL', () => {
    const { browser, handoff, history, location } = setup(
      ROUTE, '#token=' + TOKEN, '', {
        navigationId: 10,
        marker: 'history',
      },
    );

    expect(sanitizeVerificationHistory(
      browser, handoff, {
        navigationId: 20,
        marker: 'event',
      },
    )).toEqual({
      kind: 'SANITIZED',
      state: {
        navigationId: 20,
        marker: 'event',
      },
    });

    expect(location.hash).toBe('');
    expect(history.state).toEqual({
      navigationId: 10,
      marker: 'history',
    });
  });

  it.each([null, undefined])(
    'preserves explicit empty event state %s',
    eventState => {
      const { browser, handoff, history } = setup(
        ROUTE, '', '', {
          navigationId: 10,
          [KEY]: ROUTE + '#token=' + TOKEN,
        },
      );

      expect(sanitizeVerificationHistory(
        browser, handoff, eventState,
      )).toEqual({
        kind: 'SANITIZED',
        state: eventState,
      });

      expect(history.state).toEqual({
        navigationId: 10,
      });
    },
  );

  it('fails closed if unsafe actual history cannot be cleaned', () => {
    const { browser, handoff, history } = setup(
      ROUTE, '', '', {
        [KEY]: ROUTE + '#token=' + TOKEN,
      },
    );

    history.replaceState.mockImplementation(() => {});

    expect(sanitizeVerificationHistory(
      browser, handoff, { navigationId: 20 },
    )).toEqual({ kind: 'FAILED' });

    expect(handoff.discard).toHaveBeenCalled();
  });

  it('fails closed when actual history state cannot be read', () => {
    const { browser, handoff, history } = setup();

    Object.defineProperty(history, 'state', {
      get() {
        throw new Error('History unavailable');
      },
    });

    expect(sanitizeVerificationHistory(
      browser, handoff, { navigationId: 20 },
    )).toEqual({ kind: 'FAILED' });

    expect(handoff.discard).toHaveBeenCalled();
  });

  it('preserves unrelated navigation metadata in both states', () => {
    const actual = {
      navigationId: 10,
      [KEY]: '/player-stats?view=summary',
    };

    const { browser, handoff, history } = setup(
      '/login', '', '', actual,
    );

    expect(sanitizeVerificationHistory(
      browser, handoff, {
        navigationId: 20,
        [KEY]: '/player-stats#details',
      },
    )).toEqual({ kind: 'UNCHANGED' });

    expect(history.state).toBe(actual);
    expect(history.replaceState).not.toHaveBeenCalled();
    expect(handoff.discard).not.toHaveBeenCalled();
  });

  it('preserves ordinary navigation', () => {
    const { browser, handoff, history } = setup(
      '/player-stats',
      '#details',
      '?view=summary',
      { navigationId: 6 },
    );

    expect(
      sanitizeVerificationHistory(browser, handoff),
    ).toEqual({ kind: 'UNCHANGED' });

    expect(history.replaceState).not.toHaveBeenCalled();
    expect(handoff.discard).not.toHaveBeenCalled();
  });

  it('sanitizes password recovery URLs', () => {
    const { browser, handoff, history } = setup(
      '/auth/reset-password',
      '#token=' + TOKEN,
    );

    expect(
      sanitizeVerificationHistory(browser, handoff),
    ).toEqual({ kind: 'SANITIZED', state: null });

    expect(history.replaceState).toHaveBeenCalledTimes(1);

    expect(history.replaceState).toHaveBeenCalledWith(
      null,
      '',
      '/auth/reset-password',
    );

    expect(browser.location.pathname)
      .toBe('/auth/reset-password');

    expect(browser.location.hash).toBe('');
    expect(browser.location.search).toBe('');
    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('fails closed when replaceState throws', () => {
    const { browser, handoff, history } =
      setup(ROUTE, '#token=' + TOKEN);

    history.replaceState.mockImplementation(() => {
      throw new Error('Browser history unavailable');
    });

    expect(
      sanitizeVerificationHistory(browser, handoff),
    ).toEqual({ kind: 'FAILED' });

    expect(handoff.discard).toHaveBeenCalled();
  });

  it('fails when the browser URL remains unsafe', () => {
    const { browser, handoff, history } =
      setup(ROUTE, '#token=' + TOKEN);

    history.replaceState.mockImplementation(() => {});

    expect(
      sanitizeVerificationHistory(browser, handoff),
    ).toEqual({ kind: 'FAILED' });
  });

  it('fails when alternate state remains unsafe', () => {
    const { browser, handoff, history } = setup(
      ROUTE,
      '',
      '',
      {
        [KEY]: ROUTE + '#token=' + TOKEN,
      },
    );

    history.replaceState.mockImplementation(() => {});

    expect(
      sanitizeVerificationHistory(browser, handoff),
    ).toEqual({ kind: 'FAILED' });
  });

  it('does not repeat cleanup for a sanitized entry', () => {
    const { browser, handoff, history } =
      setup(ROUTE, '#token=' + TOKEN);

    expect(
      sanitizeVerificationHistory(browser, handoff).kind,
    ).toBe('SANITIZED');

    expect(
      sanitizeVerificationHistory(browser, handoff).kind,
    ).toBe('UNCHANGED');

    expect(history.replaceState).toHaveBeenCalledTimes(1);
    expect(handoff.discard).toHaveBeenCalledTimes(1);
  });

  it('does not return the removed token', () => {
    const { browser, handoff } = setup(
      ROUTE,
      '#token=' + TOKEN,
      '',
      {
        [KEY]: ROUTE + '#token=' + TOKEN,
      },
    );

    const result =
      sanitizeVerificationHistory(browser, handoff);

    expect(JSON.stringify(result))
      .not.toContain(TOKEN);
  });
});
