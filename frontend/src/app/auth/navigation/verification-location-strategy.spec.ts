import {
  DOCUMENT,
  PlatformLocation,
  type LocationChangeListener,
} from '@angular/common';

import {
  TestBed,
} from '@angular/core/testing';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from './verification-bootstrap';

import {
  VerificationLocationStrategy,
} from './verification-location-strategy';

const ROUTE = '/auth/verify-email';
const TOKEN = 'A'.repeat(43);
const KEY = 'ɵrouterUrl';

function setup(
  pathname = ROUTE,
  hash = '',
  state: unknown = null,
) {
  const location = {
    pathname,
    hash,
    search: '',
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

  let popListener: LocationChangeListener | undefined;
  let hashListener: LocationChangeListener | undefined;

  const removePop = vi.fn();
  const removeHash = vi.fn();

  const platform = {
    getBaseHrefFromDOM: () => '/',
    onPopState: vi.fn(
      (listener: LocationChangeListener) => {
        popListener = listener;
        return removePop;
      },
    ),
    onHashChange: vi.fn(
      (listener: LocationChangeListener) => {
        hashListener = listener;
        return removeHash;
      },
    ),
  };

  const handoff = { discard: vi.fn() };

  TestBed.configureTestingModule({
    providers: [
      VerificationLocationStrategy,
      {
        provide: PlatformLocation,
        useValue: platform,
      },
      {
        provide: DOCUMENT,
        useValue: {
          defaultView: browser,
        },
      },
      {
        provide: VERIFICATION_TOKEN_HANDOFF,
        useValue: handoff,
      },
    ],
  });

  const strategy = TestBed.inject(
    VerificationLocationStrategy,
  );

  const listener = vi.fn();

  strategy.onPopState(listener);

  return {
    strategy,
    listener,
    handoff,
    history,
    location,
    removePop,
    removeHash,

    emitPop(eventState: unknown = history.state) {
      popListener?.({
        type: 'popstate',
        state: eventState,
      });
    },

    emitHash(eventState: unknown = history.state) {
      hashListener?.({
        type: 'hashchange',
        state: eventState,
      });
    },
  };
}

afterEach(() => {
  TestBed.resetTestingModule();
});

describe('VerificationLocationStrategy', () => {
  it('forwards ordinary browser navigation unchanged', () => {
    const context = setup(
      '/player-stats',
      '#details',
      { navigationId: 1 },
    );

    context.emitPop();

    expect(context.listener)
      .toHaveBeenCalledExactlyOnceWith({
        type: 'popstate',
        state: { navigationId: 1 },
      });

    expect(context.history.replaceState)
      .not.toHaveBeenCalled();

    expect(context.handoff.discard)
      .not.toHaveBeenCalled();
  });

  it('sanitizes verification URLs before forwarding popstate', () => {
    const context = setup(
      ROUTE,
      '#token=' + TOKEN,
    );

    context.listener.mockImplementation(() => {
      expect(context.location.hash).toBe('');
    });

    context.emitPop();

    expect(context.listener)
      .toHaveBeenCalledTimes(1);

    expect(context.handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('sanitizes hashchange events', () => {
    const context = setup(
      ROUTE,
      '#token=' + TOKEN,
    );

    context.emitHash();

    expect(context.location.hash).toBe('');

    expect(context.listener)
      .toHaveBeenCalledExactlyOnceWith({
        type: 'hashchange',
        state: null,
        hasUAVisualTransition: undefined,
      });
  });

  it('forwards sanitized alternate Router state', () => {
    const context = setup();

    context.emitPop({
      navigationId: 4,
      [KEY]: ROUTE + '#token=' + TOKEN,
    });

    expect(context.listener)
      .toHaveBeenCalledExactlyOnceWith({
        type: 'popstate',
        state: { navigationId: 4 },
        hasUAVisualTransition: undefined,
      });

    expect(context.history.state).toBeNull();

    expect(context.history.replaceState)
      .not.toHaveBeenCalled();
  });

  it('sanitizes alternate verification URLs on other routes', () => {
    const context = setup('/login');

    context.emitPop({
      navigationId: 5,
      [KEY]: ROUTE + '?token=' + TOKEN,
    });

    expect(context.location.pathname)
      .toBe('/login');

    expect(context.listener)
      .toHaveBeenCalledExactlyOnceWith({
        type: 'popstate',
        state: { navigationId: 5 },
        hasUAVisualTransition: undefined,
      });
  });

  it('cleans actual history before forwarding a clean event', () => {
    const context = setup(ROUTE, '', {
      navigationId: 10,
      [KEY]: ROUTE + '#token=' + TOKEN,
    });

    context.listener.mockImplementation(() => {
      expect(context.history.state).toEqual({
        navigationId: 10,
      });
    });

    context.emitPop({ navigationId: 20 });

    expect(context.listener)
      .toHaveBeenCalledExactlyOnceWith({
        type: 'popstate',
        state: { navigationId: 20 },
        hasUAVisualTransition: undefined,
      });
  });

  it('keeps history and event metadata separate on hashchange', () => {
    const context = setup(ROUTE, '', {
      navigationId: 10,
      [KEY]: ROUTE + '#token=' + TOKEN,
    });

    context.emitHash({
      navigationId: 20,
      [KEY]: ROUTE + '?token=' + TOKEN,
    });

    expect(context.history.state).toEqual({
      navigationId: 10,
    });

    expect(context.listener)
      .toHaveBeenCalledExactlyOnceWith({
        type: 'hashchange',
        state: { navigationId: 20 },
        hasUAVisualTransition: undefined,
      });
  });

  it('blocks a clean event when actual history cleanup fails', () => {
    const context = setup(ROUTE, '', {
      [KEY]: ROUTE + '#token=' + TOKEN,
    });

    context.history.replaceState.mockImplementation(() => {});

    context.emitPop({ navigationId: 20 });

    expect(context.listener).not.toHaveBeenCalled();
    expect(context.handoff.discard).toHaveBeenCalled();
  });

  it('blocks routing when browser cleanup throws', () => {
    const context = setup(
      ROUTE,
      '#token=' + TOKEN,
    );

    context.history.replaceState
      .mockImplementation(() => {
        throw new Error('Cleanup failed');
      });

    context.emitPop();

    expect(context.listener)
      .not.toHaveBeenCalled();

    expect(context.handoff.discard)
      .toHaveBeenCalled();
  });

  it('blocks routing when cleanup does not take effect', () => {
    const context = setup(
      ROUTE,
      '#token=' + TOKEN,
    );

    context.history.replaceState
      .mockImplementation(() => {});

    context.emitHash();

    expect(context.listener)
      .not.toHaveBeenCalled();
  });

  it('preserves clean verification navigation', () => {
    const context = setup();

    context.emitPop();

    expect(context.listener)
      .toHaveBeenCalledTimes(1);

    expect(context.handoff.discard)
      .not.toHaveBeenCalled();
  });

  it('sanitizes password recovery navigation', () => {
    const context = setup(
      '/auth/reset-password',
      '#token=' + TOKEN,
    );

    context.emitPop();

    expect(context.listener)
      .toHaveBeenCalledTimes(1);

    expect(context.history.replaceState)
      .toHaveBeenCalledTimes(1);

    expect(context.history.replaceState)
      .toHaveBeenCalledWith(
        null,
        '',
        '/auth/reset-password',
      );

    expect(context.handoff.discard)
      .toHaveBeenCalledTimes(1);

    expect(
      context.history.replaceState.mock.invocationCallOrder[0],
    ).toBeLessThan(
      context.listener.mock.invocationCallOrder[0],
    );
  });

  it('removes browser listeners when destroyed', () => {
    const context = setup();

    context.strategy.ngOnDestroy();

    expect(context.removePop)
      .toHaveBeenCalledTimes(1);

    expect(context.removeHash)
      .toHaveBeenCalledTimes(1);
  });
});
