import { TestBed } from '@angular/core/testing';

import {
  Router,
  provideRouter,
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

import { routes } from '../../app.routes';

import {
  ForgotPassword,
} from '../../pages/forgot-password/forgot-password';

import {
  ResetPassword,
} from '../../pages/reset-password/reset-password';

import {
  ForgotPasswordWorkflowService,
} from '../services/forgot-password-workflow.service';

import {
  ResetPasswordWorkflowService,
} from '../services/reset-password-workflow.service';

import {
  VERIFICATION_TOKEN_HANDOFF,
} from './verification-bootstrap';

const RECOVERY_ROUTES = [
  {
    path: 'auth/forgot-password',
    component: ForgotPassword,
  },
  {
    path: 'auth/reset-password',
    component: ResetPassword,
  },
] as const;

describe('Password recovery application routes', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it.each(RECOVERY_ROUTES)(
    'registers exactly one $path route',
    ({ path }) => {
      expect(
        routes.filter(route => route.path === path),
      ).toHaveLength(1);
    },
  );

  it.each(RECOVERY_ROUTES)(
    'lazy loads the correct component for $path',
    async ({ path, component }) => {
      const route = routes.find(
        item => item.path === path,
      );

      expect(await route!.loadComponent!())
        .toBe(component);
    },
  );

  it.each(RECOVERY_ROUTES)(
    'keeps $path publicly accessible',
    ({ path }) => {
      const route = routes.find(
        item => item.path === path,
      );

      expect(route?.canActivate).toBeUndefined();
      expect(route?.canMatch).toBeUndefined();
      expect(route?.canActivateChild).toBeUndefined();
      expect(route?.redirectTo).toBeUndefined();
    },
  );

  it.each(RECOVERY_ROUTES)(
    'places $path before the wildcard',
    ({ path }) => {
      const index = routes.findIndex(
        route => route.path === path,
      );

      expect(index).toBeGreaterThanOrEqual(0);

      expect(index).toBeLessThan(
        routes.findIndex(route => route.path === '**'),
      );
    },
  );

  function configure() {
    const forgot = {
      isPending: vi.fn(() => false),
      remainingCooldownSeconds: vi.fn(() => 0),
      requestReset: vi.fn(),
    };

    const reset = {
      reset: vi.fn(),
    };

    const handoff = {
      consume: vi.fn(() => ({ kind: 'MISSING' })),
      discard: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        {
          provide: ForgotPasswordWorkflowService,
          useValue: forgot,
        },
        {
          provide: ResetPasswordWorkflowService,
          useValue: reset,
        },
        {
          provide: VERIFICATION_TOKEN_HANDOFF,
          useValue: handoff,
        },
      ],
    });

    return { forgot, reset, handoff };
  }

  it('navigates to the actual forgot-password route', async () => {
    const { forgot, reset, handoff } = configure();

    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl(
      '/auth/forgot-password',
      ForgotPassword,
    );

    expect(TestBed.inject(Router).url)
      .toBe('/auth/forgot-password');

    expect(harness.routeNativeElement?.textContent)
      .toContain('Forgot password?');

    expect(forgot.requestReset).not.toHaveBeenCalled();
    expect(reset.reset).not.toHaveBeenCalled();
    expect(handoff.consume).not.toHaveBeenCalled();
  });

  it('navigates to the actual reset-password route', async () => {
    const { forgot, reset, handoff } = configure();

    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl(
      '/auth/reset-password',
      ResetPassword,
    );

    expect(TestBed.inject(Router).url)
      .toBe('/auth/reset-password');

    expect(harness.routeNativeElement?.textContent)
      .toContain('Reset link unavailable');

    expect(handoff.consume)
      .toHaveBeenCalledExactlyOnceWith(
        window,
        '/auth/reset-password',
      );

    expect(reset.reset).not.toHaveBeenCalled();
    expect(forgot.requestReset).not.toHaveBeenCalled();
  });

  it('supports navigation from an unavailable link to a new request', async () => {
    const { forgot, reset } = configure();

    const harness = await RouterTestingHarness.create();

    await harness.navigateByUrl(
      '/auth/reset-password',
      ResetPassword,
    );

    await harness.navigateByUrl(
      '/auth/forgot-password',
      ForgotPassword,
    );

    expect(harness.routeNativeElement?.textContent)
      .toContain('Send reset link');

    expect(forgot.requestReset).not.toHaveBeenCalled();
    expect(reset.reset).not.toHaveBeenCalled();
  });
});
