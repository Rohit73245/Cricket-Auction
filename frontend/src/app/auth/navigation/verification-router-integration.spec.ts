import { DOCUMENT } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import {
  provideRouter,
  Router,
  DefaultUrlSerializer,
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
  EmailVerification,
} from '../../pages/email-verification/email-verification';

import {
  EmailVerificationWorkflowService,
} from '../services/email-verification-workflow.service';

import {
  VerificationUrlSerializer,
} from './verification-url-serializer';

import {
  VerificationRouter,
} from './verification-router';

const ROUTE = '/auth/verify-email';
const TOKEN = 'A'.repeat(43);

@Component({
  template: 'Test destination',
})
class TestDestination {}

async function setup(
  initialHash = '#token=' + TOKEN,
  initialSearch = '',
) {
  const location = {
    pathname: ROUTE,
    search: initialSearch,
    hash: initialHash,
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

  const workflow = {
    verify: vi.fn().mockResolvedValue({
      kind: 'VERIFIED',
    }),
  };

  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        {
          path: 'auth/verify-email',
          component: EmailVerification,
        },
        {
          path: 'other',
          component: TestDestination,
        },
        {
          path: 'redirect-to-verification',
          redirectTo: 'auth/verify-email',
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
      {
        provide: EmailVerificationWorkflowService,
        useValue: workflow,
      },
    ],
  });

  const document = TestBed.inject(DOCUMENT);

  vi.spyOn(document, 'defaultView', 'get')
    .mockReturnValue(browser as unknown as (Window & typeof globalThis));

  TestBed.inject(
    VerificationNavigationService,
  ).start();

  const router = TestBed.inject(Router);

  const handoff = TestBed.inject(
    VERIFICATION_TOKEN_HANDOFF,
  );

  const harness =
    await RouterTestingHarness.create();

  return {
    harness,
    router,
    workflow,
    handoff,
    browser,
    location,
    history,
  };
}

describe('Verification Router integration', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('cleans the credential URL before route activation', async () => {
    const {
      harness,
      location,
      history,
      workflow,
      router,
    } = await setup();

    expect(location.hash).toBe('');
    expect(location.search).toBe('');
    expect(history.replaceState)
      .toHaveBeenCalledTimes(1);

    await harness.navigateByUrl(
      ROUTE,
      EmailVerification,
    );

    expect(router.url).toBe(ROUTE);
    expect(workflow.verify)
      .toHaveBeenCalledExactlyOnceWith(TOKEN);
  });

  it('consumes the credential only once across route reentry', async () => {
    const { harness, workflow } = await setup();

    await harness.navigateByUrl(
      ROUTE,
      EmailVerification,
    );

    await harness.navigateByUrl('/other');

    const page = await harness.navigateByUrl(
      ROUTE,
      EmailVerification,
    );

    expect(workflow.verify)
      .toHaveBeenCalledTimes(1);

    expect(page.state()).toBe('INVALID_LINK');
  });

  it('discards the credential on another initial route', async () => {
    const { harness, workflow } = await setup();

    await harness.navigateByUrl('/other');

    const page = await harness.navigateByUrl(
      ROUTE,
      EmailVerification,
    );

    expect(workflow.verify)
      .not.toHaveBeenCalled();

    expect(page.state()).toBe('INVALID_LINK');
  });

  it('rejects credentials when navigation redirects into verification', async () => {
    const { harness, workflow } = await setup();

    const page = await harness.navigateByUrl(
      '/redirect-to-verification',
      EmailVerification,
    );

    expect(workflow.verify).not.toHaveBeenCalled();
    expect(page.state()).toBe('INVALID_LINK');
  });

  it('does not verify a missing credential', async () => {
    const { harness, workflow } = await setup('');

    const page = await harness.navigateByUrl(
      ROUTE,
      EmailVerification,
    );

    expect(workflow.verify)
      .not.toHaveBeenCalled();

    expect(page.state()).toBe('INVALID_LINK');
  });

  it('rejects malformed credentials', async () => {
    const { harness, workflow } =
      await setup('#token=invalid');

    const page = await harness.navigateByUrl(
      ROUTE,
      EmailVerification,
    );

    expect(workflow.verify)
      .not.toHaveBeenCalled();

    expect(page.state()).toBe('INVALID_LINK');
  });

  it('rejects query-bearing verification links', async () => {
    const { harness, workflow, location } =
      await setup('#token=' + TOKEN, '?extra=1');

    expect(location.search).toBe('');
    expect(location.hash).toBe('');

    const page = await harness.navigateByUrl(
      ROUTE,
      EmailVerification,
    );

    expect(workflow.verify)
      .not.toHaveBeenCalled();

    expect(page.state()).toBe('INVALID_LINK');
  });

  it('discards unconsumed credentials on pagehide', async () => {
    const { harness, browser, workflow } =
      await setup();

    browser.dispatchEvent(
      new Event('pagehide'),
    );

    const page = await harness.navigateByUrl(
      ROUTE,
      EmailVerification,
    );

    expect(workflow.verify)
      .not.toHaveBeenCalled();

    expect(page.state()).toBe('INVALID_LINK');
  });

  it('rejects a credential-bearing router navigation', async () => {
    const { harness, workflow, handoff, browser } =
      await setup();

    await harness.navigateByUrl(
      ROUTE + '#token=' + TOKEN,
      EmailVerification,
    );

    expect(workflow.verify)
      .not.toHaveBeenCalled();

    expect(handoff.consume(browser).kind)
      .toBe('ALREADY_CONSUMED');
  });


  it('uses the production verification URL serializer', async () => {
    await setup();

    expect(TestBed.inject(Router))
      .toBeInstanceOf(VerificationRouter);

    expect(TestBed.inject(UrlSerializer))
      .toBeInstanceOf(VerificationUrlSerializer);
  });

  it.each([
    '#token=' + TOKEN,
    '?token=' + TOKEN,
    ';token=' + TOKEN,
    '#token=%ZZ',
    '?unexpected=1',
  ])('sanitizes unsafe string navigation %s', async suffix => {
    const { harness, router, workflow } = await setup();

    const page = await harness.navigateByUrl(
      ROUTE + suffix,
      EmailVerification,
    );

    expect(router.url).toBe(ROUTE);
    expect(workflow.verify).not.toHaveBeenCalled();
    expect(page.state()).toBe('INVALID_LINK');
  });

  it('rejects a direct credential-bearing UrlTree', async () => {
    const { router, workflow, handoff, browser } =
      await setup();

    const tree = new DefaultUrlSerializer().parse(
      ROUTE + '#token=' + TOKEN,
    );

    await router.navigateByUrl(tree);

    expect(router.url).toBe(ROUTE);
    expect(workflow.verify).not.toHaveBeenCalled();
    expect(handoff.consume(browser).kind)
      .toBe('ALREADY_CONSUMED');
  });

  it('rejects credentials supplied through Router.navigate', async () => {
    const { router, workflow } = await setup();

    await router.navigate(
      ['/auth/verify-email'],
      { fragment: 'token=' + TOKEN },
    );

    expect(router.url).toBe(ROUTE);
    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('rejects an alternate credential-bearing browser URL', async () => {
    const { router, workflow } = await setup();

    await router.navigateByUrl(ROUTE, {
      browserUrl: ROUTE + '#token=' + TOKEN,
    });

    expect(router.url).toBe(ROUTE);
    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('rejects an alternate browser UrlTree containing credentials', async () => {
    const { router, workflow } = await setup();

    const browserUrl = new DefaultUrlSerializer().parse(
      ROUTE + '#token=' + TOKEN,
    );

    await router.navigateByUrl(ROUTE, { browserUrl });

    expect(router.url).toBe(ROUTE);
    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('preserves ordinary non-verification navigation', async () => {
    const { router, workflow } = await setup('');

    await router.navigateByUrl('/other?view=summary#details');

    expect(router.url).toBe('/other?view=summary#details');
    expect(workflow.verify).not.toHaveBeenCalled();
  });



  it('keeps the successful string navigation tree credential-free', async () => {
    const { router, workflow } = await setup();

    await router.navigateByUrl(
      ROUTE + '#token=' + TOKEN,
    );

    const navigation =
      router.lastSuccessfulNavigation();

    expect(navigation).not.toBeNull();
    expect(navigation?.initialUrl.fragment).toBeNull();
    expect(navigation?.extractedUrl.fragment).toBeNull();
    expect(navigation?.finalUrl?.fragment).toBeNull();
    expect(router.routerState.snapshot.root.fragment)
      .toBeNull();

    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('keeps direct UrlTree navigation state credential-free', async () => {
    const { router, workflow } = await setup();

    const tree = new DefaultUrlSerializer().parse(
      ROUTE + '#token=' + TOKEN,
    );

    await router.navigateByUrl(tree);

    const navigation =
      router.lastSuccessfulNavigation();

    expect(navigation).not.toBeNull();
    expect(navigation?.initialUrl.fragment).toBeNull();
    expect(navigation?.extractedUrl.fragment).toBeNull();
    expect(navigation?.finalUrl?.fragment).toBeNull();
    expect(router.routerState.snapshot.root.fragment)
      .toBeNull();

    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('keeps programmatic fragment navigation state credential-free', async () => {
    const { router, workflow } = await setup();

    await router.navigate(
      ['/auth/verify-email'],
      { fragment: 'token=' + TOKEN },
    );

    const navigation =
      router.lastSuccessfulNavigation();

    expect(navigation).not.toBeNull();
    expect(navigation?.initialUrl.fragment).toBeNull();
    expect(navigation?.finalUrl?.fragment).toBeNull();
    expect(router.routerState.snapshot.root.fragment)
      .toBeNull();

    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('keeps alternate browser URL state credential-free', async () => {
    const { router, workflow } = await setup();

    await router.navigateByUrl(ROUTE, {
      browserUrl: ROUTE + '#token=' + TOKEN,
    });

    const navigation =
      router.lastSuccessfulNavigation();

    expect(navigation).not.toBeNull();

    const browserUrl = navigation?.extras.browserUrl;

    if (typeof browserUrl === 'string') {
      expect(browserUrl).not.toContain(TOKEN);
    } else if (browserUrl !== undefined) {
      expect(browserUrl.fragment).toBeNull();
    }

    expect(workflow.verify).not.toHaveBeenCalled();
  });


  it('does not retain verification fragment creation options', async () => {
    const { router, workflow } = await setup();

    await router.navigate(
      ['/auth/verify-email'],
      { fragment: 'token=' + TOKEN },
    );

    const navigation = router.lastSuccessfulNavigation();

    expect(navigation).not.toBeNull();
    expect(JSON.stringify(navigation?.extras))
      .not.toContain(TOKEN);

    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('does not retain verification query creation options', async () => {
    const { router, workflow } = await setup();

    await router.navigate(
      ['/auth/verify-email'],
      { queryParams: { token: TOKEN } },
    );

    const navigation = router.lastSuccessfulNavigation();

    expect(navigation).not.toBeNull();
    expect(navigation?.initialUrl.queryParams)
      .toEqual({});
    expect(JSON.stringify(navigation?.extras))
      .not.toContain(TOKEN);

    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('keeps alternate browser UrlTree state credential-free', async () => {
    const { router, workflow } = await setup();

    const browserUrl = new DefaultUrlSerializer().parse(
      ROUTE + '#token=' + TOKEN,
    );

    await router.navigateByUrl(ROUTE, { browserUrl });

    const navigation = router.lastSuccessfulNavigation();

    expect(navigation).not.toBeNull();

    const retained = navigation?.extras.browserUrl;

    if (typeof retained === 'string') {
      expect(retained).not.toContain(TOKEN);
    } else if (retained !== undefined) {
      expect(retained.fragment).toBeNull();
    }

    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('does not mutate the caller supplied verification UrlTree', async () => {
    const { router, workflow } = await setup();

    const tree = new DefaultUrlSerializer().parse(
      ROUTE + '#token=' + TOKEN,
    );

    await router.navigateByUrl(tree);

    expect(tree.fragment).toBe('token=' + TOKEN);

    expect(
      router.lastSuccessfulNavigation()?.initialUrl.fragment,
    ).toBeNull();

    expect(workflow.verify).not.toHaveBeenCalled();
  });

  it('preserves ordinary programmatic query and fragment navigation', async () => {
    const { router } = await setup('');

    await router.navigate(['/other'], {
      queryParams: { view: 'summary' },
      fragment: 'details',
    });

    expect(router.url)
      .toBe('/other?view=summary#details');
  });

  it('preserves ordinary navigation state', async () => {
    const { router } = await setup('');

    await router.navigateByUrl('/other', {
      state: { source: 'test-navigation' },
    });

    expect(router.lastSuccessfulNavigation()?.extras.state)
      .toEqual({ source: 'test-navigation' });
  });

});
