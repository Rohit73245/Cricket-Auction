import {
  Component,
} from '@angular/core';

import {
  TestBed,
} from '@angular/core/testing';

import {
  provideRouter,
  Router,
} from '@angular/router';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { App } from '../app';

import { routes } from '../app.routes';

import { Register } from '../pages/register/register';
import { Login } from '../pages/login/login';

import {
  AuthHeader,
} from '../components/auth-header/auth-header';

@Component({
  template: '<p>Test route</p>',
})
class TestRoute {}

describe('Registration routing and header integration', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],

      providers: [
        provideRouter([
          {
            path: '',
            component: TestRoute,
          },
          {
            path: 'login',
            component: TestRoute,
          },
          {
            path: 'register',
            component: TestRoute,
          },
          {
            path: 'auth/verify-email',
            component: TestRoute,
          },
          {
            path: 'auth/resend-verification',
            component: TestRoute,
          },
          {
            path: 'player-stats',
            component: TestRoute,
          },
          {
            path: 'auctions/:id',
            component: TestRoute,
          },
          {
            path: '**',
            redirectTo: '',
          },
        ]),
      ],
    }).compileComponents();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('defines exactly one lazy login route', async () => {
    const matching = routes.filter(
      route => route.path === 'login',
    );

    expect(matching).toHaveLength(1);

    expect(
      await matching[0].loadComponent!(),
    ).toBe(Login);
  });

  it('defines exactly one registration route', () => {
    expect(
      routes.filter(route => route.path === 'register'),
    ).toHaveLength(1);
  });

  it('loads the actual registration component lazily', async () => {
    const route = routes.find(
      item => item.path === 'register',
    );

    expect(route?.loadComponent).toBeDefined();

    const component =
      await route!.loadComponent!();

    expect(component).toBe(Register);
  });

  it('places registration before the wildcard route', () => {
    const registrationIndex = routes.findIndex(
      route => route.path === 'register',
    );

    const wildcardIndex = routes.findIndex(
      route => route.path === '**',
    );

    expect(registrationIndex).toBeGreaterThanOrEqual(0);

    expect(wildcardIndex).toBeGreaterThan(
      registrationIndex,
    );
  });

  it.each([
    '',
    '/player-stats',
    '/auctions/test-auction',
  ])(
    'preserves the existing header on %s',
    async url => {
      const fixture = TestBed.createComponent(App);

      const router = TestBed.inject(Router);

      fixture.detectChanges();

      await router.navigateByUrl(url || '/');

      fixture.detectChanges();

      await fixture.whenStable();

      expect(
        fixture.nativeElement.querySelector(
          'app-header',
        ),
      ).not.toBeNull();

      expect(
        fixture.nativeElement.querySelector(
          'app-auth-header',
        ),
      ).toBeNull();
    },
  );

  it.each([
    '/register',
    '/register?source=test',
    '/register#form',
    '/login',
    '/login?returnUrl=%2Fplayer-stats',
    '/auth/verify-email',
    '/auth/resend-verification',
  ])(
    'uses the minimal authentication header on %s',
    async url => {
      const fixture = TestBed.createComponent(App);

      const router = TestBed.inject(Router);

      fixture.detectChanges();

      await router.navigateByUrl(url);

      fixture.detectChanges();

      await fixture.whenStable();

      expect(
        fixture.nativeElement.querySelector(
          'app-auth-header',
        ),
      ).not.toBeNull();

      expect(
        fixture.nativeElement.querySelector(
          'app-header',
        ),
      ).toBeNull();
    },
  );

  it('restores the existing header when leaving registration', async () => {
    const fixture = TestBed.createComponent(App);

    const router = TestBed.inject(Router);

    fixture.detectChanges();

    await router.navigateByUrl('/register');

    fixture.detectChanges();

    expect(
      fixture.componentInstance.minimalHeader(),
    ).toBe(true);

    await router.navigateByUrl('/player-stats');

    fixture.detectChanges();

    expect(
      fixture.componentInstance.minimalHeader(),
    ).toBe(false);

    expect(
      fixture.nativeElement.querySelector(
        'app-header',
      ),
    ).not.toBeNull();
  });

  it('uses the existing header after an unknown route redirect', async () => {
    const fixture = TestBed.createComponent(App);

    const router = TestBed.inject(Router);

    fixture.detectChanges();

    await router.navigateByUrl('/register/unknown');

    fixture.detectChanges();

    expect(
      fixture.componentInstance.minimalHeader(),
    ).toBe(false);
  });

  it('renders the approved minimal header contents', () => {
    const fixture = TestBed.createComponent(AuthHeader);

    fixture.detectChanges();

    const element = fixture.nativeElement;

    expect(element.textContent).toContain(
      'Cricket Auction',
    );

    expect(
      element.querySelector('.auth-brand svg'),
    ).not.toBeNull();

    expect(
      element.querySelector('app-theme-toggle'),
    ).not.toBeNull();

    expect(
      element.querySelectorAll('a').length,
    ).toBe(1);

    expect(
      element.querySelector('nav'),
    ).toBeNull();
  });
});
