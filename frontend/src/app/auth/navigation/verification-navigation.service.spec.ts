import { DOCUMENT } from '@angular/common';

import { TestBed } from '@angular/core/testing';

import {
  NavigationStart,
  NavigationEnd,
  NavigationCancel,
  NavigationError,
  NavigationSkipped,
  NavigationCancellationCode,
  NavigationSkippedCode,
  Router,
  type Event as RouterEvent,
} from '@angular/router';

import { Subject } from 'rxjs';

import {
  describe,
  expect,
  it,
  vi,
  afterEach,
} from 'vitest';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from './verification-bootstrap';

import {
  VerificationNavigationService,
} from './verification-navigation.service';

const ROUTE = '/auth/verify-email';

function setup(hasWindow = true) {
  const events = new Subject<RouterEvent>();

  const handoff = {
    discard: vi.fn(),
  };

  const browser = new EventTarget();

  const addListener = vi.spyOn(
    browser,
    'addEventListener',
  );

  const removeListener = vi.spyOn(
    browser,
    'removeEventListener',
  );

  TestBed.configureTestingModule({
    providers: [
      {
        provide: Router,
        useValue: {
          events: events.asObservable(),
        },
      },
      {
        provide: VERIFICATION_TOKEN_HANDOFF,
        useValue: handoff,
      },
      {
        provide: DOCUMENT,
        useValue: {
          defaultView: hasWindow
            ? browser
            : null,
        },
      },
    ],
  });

  const service = TestBed.inject(
    VerificationNavigationService,
  );

  return {
    events,
    handoff,
    browser,
    addListener,
    removeListener,
    service,
  };
}

describe('VerificationNavigationService', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('preserves the initial clean verification navigation', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.next(
      new NavigationStart(1, ROUTE),
    );

    expect(handoff.discard)
      .not.toHaveBeenCalled();
  });

  it('preserves the handoff on successful initial navigation', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.next(
      new NavigationStart(1, ROUTE),
    );

    events.next(
      new NavigationEnd(1, ROUTE, ROUTE),
    );

    expect(handoff.discard)
      .not.toHaveBeenCalled();
  });

  it.each([
    '/',
    '/login',
    '/register',
    '/player-stats',
    '/auth/reset-password',
    ROUTE + '?unexpected=1',
    ROUTE + '#token=example',
  ])('discards on unsupported navigation %s', url => {
    const { service, events, handoff } = setup();

    service.start();

    events.next(
      new NavigationStart(1, url),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards when leaving the verification route', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.next(
      new NavigationStart(1, ROUTE),
    );

    events.next(
      new NavigationStart(2, '/login'),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards on repeated verification navigation', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.next(
      new NavigationStart(1, ROUTE),
    );

    events.next(
      new NavigationStart(2, ROUTE),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards on navigation cancellation', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.next(
      new NavigationStart(1, ROUTE),
    );

    events.next(
      new NavigationCancel(
        1,
        ROUTE,
        'Cancelled',
        NavigationCancellationCode.GuardRejected,
      ),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards on navigation error', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.next(
      new NavigationStart(1, ROUTE),
    );

    events.next(
      new NavigationError(
        1,
        ROUTE,
        new Error('Navigation failed'),
      ),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards on skipped navigation', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.next(
      new NavigationSkipped(
        1,
        ROUTE,
        'Skipped',
        NavigationSkippedCode.IgnoredSameUrlNavigation,
      ),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards when the router event stream fails', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.error(
      new Error('Event stream failed'),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards when the router event stream completes', () => {
    const { service, events, handoff } = setup();

    service.start();

    events.complete();

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('discards on browser pagehide', () => {
    const {
      service,
      browser,
      handoff,
    } = setup();

    service.start();

    browser.dispatchEvent(
      new Event('pagehide'),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('does not restore a discarded handoff on pageshow', () => {
    const {
      service,
      browser,
      events,
      handoff,
    } = setup();

    service.start();

    browser.dispatchEvent(
      new Event('pagehide'),
    );

    browser.dispatchEvent(
      new Event('pageshow'),
    );

    events.next(
      new NavigationStart(1, ROUTE),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('starts only once', () => {
    const {
      service,
      events,
      handoff,
      addListener,
    } = setup();

    service.start();
    service.start();
    service.start();

    expect(addListener)
      .toHaveBeenCalledTimes(1);

    events.next(
      new NavigationStart(1, ROUTE),
    );

    expect(handoff.discard)
      .not.toHaveBeenCalled();
  });

  it('discards and removes listeners on destruction', () => {
    const {
      service,
      handoff,
      events,
      browser,
      addListener,
      removeListener,
    } = setup();

    service.start();

    const listener =
      addListener.mock.calls[0][1];

    TestBed.resetTestingModule();

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);

    expect(removeListener)
      .toHaveBeenCalledWith(
        'pagehide',
        listener,
      );

    events.next(
      new NavigationStart(2, '/login'),
    );

    browser.dispatchEvent(
      new Event('pagehide'),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });

  it('handles a document without a browser window', () => {
    const {
      service,
      events,
      handoff,
      addListener,
    } = setup(false);

    service.start();

    expect(addListener)
      .not.toHaveBeenCalled();

    events.next(
      new NavigationStart(1, '/login'),
    );

    expect(handoff.discard)
      .toHaveBeenCalledTimes(1);
  });
});
