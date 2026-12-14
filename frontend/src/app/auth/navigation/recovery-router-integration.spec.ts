import { DOCUMENT, Location } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import {
  DefaultUrlSerializer,
  provideRouter,
  Router,
  UrlSerializer,
} from '@angular/router';

import {
  RouterTestingHarness,
} from '@angular/router/testing';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  prepareVerificationBootstrap,
  VERIFICATION_TOKEN_HANDOFF,
} from './verification-bootstrap';

import {
  VerificationNavigationService,
} from './verification-navigation.service';

import {
  VerificationUrlSerializer,
} from './verification-url-serializer';

import {
  VerificationRouter,
} from './verification-router';

const RESET = '/auth/reset-password';
const VERIFY = '/auth/verify-email';
const TOKEN = 'A'.repeat(43);

@Component({
  template: 'Test destination',
})
class TestDestination {}

async function setup(
  pathname = RESET,
  hash = '#token=' + TOKEN,
  search = '',
) {
  const location = {
    pathname,
    hash,
    search,
  };

  const history = {
    state: null,
    replaceState: vi.fn(
      (_state: unknown, _title: string, url: string) => {
        location.pathname = url;
        location.search = '';
        location.hash = '';
      },
    ),
  };

  const browser = Object.assign(
    new EventTarget(),
    { location, history },
  );

  const preparation =
    prepareVerificationBootstrap(browser);

  if (preparation.kind !== 'READY') {
    throw new Error('Unexpected bootstrap failure');
  }

  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        {
          path: 'auth/reset-password',
          component: TestDestination,
        },
        {
          path: 'auth/verify-email',
          component: TestDestination,
        },
        {
          path: 'other',
          component: TestDestination,
        },
        {
          path: 'redirect-to-reset',
          redirectTo: 'auth/reset-password',
          pathMatch: 'full',
        },
        {
          path: '',
          component: TestDestination,
        },
      ]),
      preparation.context.provider,
      VerificationUrlSerializer,
      {
        provide: UrlSerializer,
        useExisting: VerificationUrlSerializer,
      },
      {
        provide: Router,
        useClass: VerificationRouter,
      },
    ],
  });

  vi.spyOn(
    TestBed.inject(DOCUMENT),
    'defaultView',
    'get',
  ).mockReturnValue(
    browser as unknown as Window & typeof globalThis,
  );

  TestBed.inject(
    VerificationNavigationService,
  ).start();

  const router = TestBed.inject(Router);

  const handoff = TestBed.inject(
    VERIFICATION_TOKEN_HANDOFF,
  );

  const discard = vi.spyOn(handoff, 'discard');

  const harness =
    await RouterTestingHarness.create();

  return {
    router,
    handoff,
    discard,
    harness,
    browser,
    location,
    history,
    angularLocation: TestBed.inject(Location),
  };
}

describe('Password recovery Router integration', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('cleans initial reset URL before navigation', async () => {
    const context = await setup();

    expect(context.location.hash).toBe('');
    expect(context.location.search).toBe('');

    expect(context.history.replaceState)
      .toHaveBeenCalledTimes(1);

    await context.harness.navigateByUrl(RESET);

    expect(context.router.url).toBe(RESET);

    expect(context.discard).not.toHaveBeenCalled();
  });

  it.each([
    '#token=' + TOKEN,
    '?token=' + TOKEN,
    ';token=' + TOKEN,
    '/unexpected',
    '#invalid',
  ])('sanitizes programmatic reset URL %#', async suffix => {
    const context = await setup();

    await context.harness.navigateByUrl(
      RESET + suffix,
    );

    expect(context.router.url).toBe(RESET);

    expect(context.angularLocation.path(true))
      .toBe(RESET);

    expect(context.discard).toHaveBeenCalled();
  });

  it.each([
    '/auth/%72eset-password',
    '/%61uth/reset-password',
    '/auth/reset%2Dpassword',
  ])('sanitizes encoded reset URL %#', async path => {
    const context = await setup();

    await context.harness.navigateByUrl(
      path + '#token=' + TOKEN,
    );

    expect(context.router.url).toBe(RESET);

    expect(context.angularLocation.path(true))
      .toBe(RESET);

    expect(context.discard).toHaveBeenCalled();
  });

  it.each([
    '#token=' + TOKEN,
    '?token=' + TOKEN,
    ';token=' + TOKEN,
  ])('sanitizes externally constructed UrlTree %#', async suffix => {
    const context = await setup();

    const tree = new DefaultUrlSerializer()
      .parse(RESET + suffix);

    await context.router.navigateByUrl(tree);

    expect(context.router.url).toBe(RESET);

    expect(context.angularLocation.path(true))
      .toBe(RESET);

    expect(context.discard).toHaveBeenCalled();
  });

  it('sanitizes alternate browser URL strings', async () => {
    const context = await setup();

    await context.router.navigateByUrl(RESET, {
      browserUrl: RESET + '#token=' + TOKEN,
    });

    expect(context.router.url).toBe(RESET);

    expect(context.angularLocation.path(true))
      .toBe(RESET);

    expect(context.discard).toHaveBeenCalled();
  });

  it('sanitizes alternate browser URL trees', async () => {
    const context = await setup();

    const tree = new DefaultUrlSerializer()
      .parse(RESET + '?token=' + TOKEN);

    await context.router.navigateByUrl(RESET, {
      browserUrl: tree,
    });

    expect(context.router.url).toBe(RESET);

    expect(context.angularLocation.path(true))
      .toBe(RESET);

    expect(context.discard).toHaveBeenCalled();
  });

  it('protects alternate reset URL on another route', async () => {
    const context = await setup();

    await context.router.navigateByUrl('/other', {
      browserUrl: RESET + '#token=' + TOKEN,
    });

    expect(context.router.url).toBe('/other');

    expect(context.angularLocation.path(true))
      .toBe(RESET);

    expect(context.discard).toHaveBeenCalled();
  });

  it('discards reset handoff on verification navigation', async () => {
    const context = await setup();

    await context.harness.navigateByUrl(VERIFY);

    expect(context.router.url).toBe(VERIFY);

    expect(context.discard).toHaveBeenCalled();
  });

  it('discards verification handoff on reset navigation', async () => {
    const context = await setup(VERIFY);

    await context.harness.navigateByUrl(RESET);

    expect(context.router.url).toBe(RESET);

    expect(context.discard).toHaveBeenCalled();
  });

  it('discards handoff on redirect to reset', async () => {
    const context = await setup();

    await context.harness.navigateByUrl(
      '/redirect-to-reset',
    );

    expect(context.router.url).toBe(RESET);

    expect(context.discard).toHaveBeenCalled();
  });

  it('discards handoff after subsequent navigation', async () => {
    const context = await setup();

    await context.harness.navigateByUrl(RESET);

    expect(context.discard).not.toHaveBeenCalled();

    await context.harness.navigateByUrl('/other');

    expect(context.discard).toHaveBeenCalled();

    await context.harness.navigateByUrl(RESET);

    expect(context.router.url).toBe(RESET);
  });

  it('discards retained handoff on pagehide', async () => {
    const context = await setup();

    context.browser.dispatchEvent(
      new Event('pagehide'),
    );

    expect(context.discard).toHaveBeenCalled();
  });

  it('preserves ordinary query and fragment navigation', async () => {
    const context = await setup();

    const url = '/other?view=summary#details';

    await context.harness.navigateByUrl(url);

    expect(context.router.url).toBe(url);

    expect(context.angularLocation.path(true))
      .toBe(url);
  });
});
