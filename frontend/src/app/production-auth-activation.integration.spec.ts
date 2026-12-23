import { AuthStateService } from './auth/state/auth-state.service';
import { AuthSessionService } from './auth/services/auth-session.service';
import { BrowserAuthCoordinationService } from './auth/coordination/browser-auth-coordination.service';
import { BrowserRevocationRestriction } from './auth/coordination/browser-revocation-restriction.service';
import {
  CoordinatedAuthStartupService,
  type CoordinatedStartupOutcome,
} from './auth/coordination/coordinated-auth-startup.service';

import { ApplicationInitStatus, signal } from '@angular/core';

import { HttpClient } from '@angular/common/http';

import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { appConfig } from './app.config';

import { DEFAULT_AUTH_API_BASE_URL } from './auth/config/auth-api.config';

import { PRODUCTION_COORDINATED_AUTH } from './auth/config/production-coordinated-auth.config';

import { VerificationNavigationService } from './auth/navigation/verification-navigation.service';

import { AuthStartupService } from './auth/services/auth-startup.service';

import { ProductionAuthStartupService } from './auth/services/production-auth-startup.service';

import { AuthApiService } from './auth/services/auth-api.service';

describe('Actual application authentication activation', () => {
  afterEach(() => TestBed.resetTestingModule());

  function setup() {
    const order: string[] = [];

    const productionStartup = {
      status: signal('COMPLETED'),
      result: signal({ kind: 'ANONYMOUS' }),
      start: vi.fn(() => {
        order.push('coordinated-startup');
      }),
      initialize: vi.fn(async () => ({
        kind: 'ANONYMOUS',
      })),
    };

    const verificationNavigation = {
      start: vi.fn(() => {
        order.push('verification-navigation');
      }),
    };

    TestBed.configureTestingModule({
      providers: [
        ...appConfig.providers,

        provideHttpClientTesting(),

        {
          provide: ProductionAuthStartupService,
          useValue: productionStartup,
        },
        {
          provide: VerificationNavigationService,
          useValue: verificationNavigation,
        },
      ],
    });

    return {
      enabled: TestBed.inject(PRODUCTION_COORDINATED_AUTH),
      startup: TestBed.inject(AuthStartupService),
      api: TestBed.inject(AuthApiService),
      client: TestBed.inject(HttpClient),
      http: TestBed.inject(HttpTestingController),
      init: TestBed.inject(ApplicationInitStatus),
      productionStartup,
      verificationNavigation,
      order,
    };
  }

  it('enables coordinated authentication in actual appConfig', () => {
    const f = setup();
    expect(f.enabled).toBe(true);
  });

  it('aliases existing startup callers to coordinated startup', () => {
    const f = setup();

    expect(f.startup).toBe(f.productionStartup);
  });

  it('preserves verification navigation before auth startup', async () => {
    const f = setup();

    await f.init.donePromise;

    expect(f.order).toEqual(['verification-navigation', 'coordinated-startup']);
  });

  it('startup is invoked once through the production alias', async () => {
    const f = setup();

    await f.init.donePromise;

    expect(f.productionStartup.start).toHaveBeenCalledTimes(1);
  });

  it.each([
    'login',
    'refresh',
    'logout',
    'session-recovery',
    'google/challenge',
    'google/login',
    'google/enrollment',
  ])('blocks legacy endpoint %s in actual application HTTP chain', async (endpoint) => {
    const f = setup();

    const url = `${DEFAULT_AUTH_API_BASE_URL}/${endpoint}`;

    await expect(firstValueFrom(f.client.post(url, null))).rejects.toMatchObject({ status: 400 });

    f.http.expectNone(url);
    f.http.verify();
  });

  it('prevents direct legacy session restoration', () => {
    const f = setup();

    expect(() => f.api.refresh()).toThrow();

    f.http.expectNone(`${DEFAULT_AUTH_API_BASE_URL}/refresh`);
    f.http.verify();
  });

  it.each([
    'register',
    'forgot-password',
    'reset-password',
    'verify-email',
    'resend-verification',
    'username-availability',
    'coordinated/login',
    'coordinated/session/restore',
    'coordinated/session/refresh',
    'coordinated/logout/execute',
    'coordinated/logout/acknowledge',
    'coordinated/revocation/reconcile',
  ])('allows approved transport destination %s', async (endpoint) => {
    const f = setup();

    const url = `${DEFAULT_AUTH_API_BASE_URL}/${endpoint}`;

    const result = firstValueFrom(f.client.post(url, {}));

    f.http.expectOne(url).flush({ fixture: true });

    await expect(result).resolves.toEqual({ fixture: true });

    f.http.verify();
  });

  it('retains account retrieval transport', async () => {
    const f = setup();

    const url = `${DEFAULT_AUTH_API_BASE_URL}/me`;

    const result = firstValueFrom(f.client.get(url));

    f.http.expectOne(url).flush({ fixture: true });

    await expect(result).resolves.toEqual({ fixture: true });

    f.http.verify();
  });
});

describe('Actual coordinated startup adapter integration', () => {
  afterEach(() => TestBed.resetTestingModule());

  function setup(readiness: CoordinatedStartupOutcome) {
    const restoreSession = vi.fn(async () => ({
      kind: 'AUTHENTICATED',
    }));

    const executeRestore = vi.fn(async () => ({
      kind: 'UNAVAILABLE',
    }));

    const inspect = vi.fn(async () => readiness);

    const required = signal(false);

    const runExclusiveSessionOperation = vi.fn(async (action: () => Promise<unknown>) => ({
      kind: 'COMPLETED',
      value: await action(),
    }));

    TestBed.configureTestingModule({
      providers: [
        ...appConfig.providers,
        provideHttpClientTesting(),
        {
          provide: VerificationNavigationService,
          useValue: { start: vi.fn() },
        },
        {
          provide: AuthSessionService,
          useValue: {
            runExclusiveSessionOperation,
            restoreSession,
          },
        },
        {
          provide: CoordinatedAuthStartupService,
          useValue: {
            initialize: inspect,
            result: signal(readiness),
          },
        },
        {
          provide: BrowserAuthCoordinationService,
          useValue: {
            executeRestore,
          },
        },
        {
          provide: BrowserRevocationRestriction,
          useValue: { required },
        },
      ],
    });

    return {
      startup: TestBed.inject(AuthStartupService),
      productionStartup: TestBed.inject(ProductionAuthStartupService),
      state: TestBed.inject(AuthStateService),
      enabled: TestBed.inject(PRODUCTION_COORDINATED_AUTH),
      restoreSession,
      executeRestore,
      inspect,
      runExclusiveSessionOperation,
      http: TestBed.inject(HttpTestingController),
    };
  }

  it('uses the real coordinated adapter by default', async () => {
    const f = setup('CONTEXT_REQUIRED');

    expect(f.enabled).toBe(true);
    expect(f.startup).toBe(f.productionStartup);

    await expect(f.startup.initialize()).resolves.toEqual({
      kind: 'ANONYMOUS',
    });

    expect(f.state.status()).toBe('ANONYMOUS');
    expect(f.inspect).toHaveBeenCalledTimes(1);
    expect(f.restoreSession).not.toHaveBeenCalled();
    expect(f.executeRestore).not.toHaveBeenCalled();

    f.http.verify();
  });

  it.each(['CONTEXT_CONFIRMATION_REQUIRED', 'CONTEXT_AVAILABLE'] as const)(
    'does not automatically mutate context for %s',
    async (readiness) => {
      const f = setup(readiness);

      await expect(f.startup.initialize()).resolves.toEqual({
        kind: 'ANONYMOUS',
      });

      expect(f.restoreSession).not.toHaveBeenCalled();
      expect(f.executeRestore).not.toHaveBeenCalled();
      expect(f.state.status()).toBe('ANONYMOUS');

      f.http.verify();
    },
  );

  it('routes restoration only through verified coordinated execution', async () => {
    const f = setup('RESTORATION_REQUIRED');

    await expect(f.startup.initialize()).resolves.toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.executeRestore).toHaveBeenCalledTimes(1);
    expect(f.restoreSession).not.toHaveBeenCalled();
    expect(f.state.status()).toBe('ANONYMOUS');

    f.http.verify();
  });

  it('does not fall back after unconfirmed coordinated readiness', async () => {
    const f = setup('UNCONFIRMED');

    await expect(f.startup.initialize()).resolves.toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.restoreSession).not.toHaveBeenCalled();
    expect(f.executeRestore).not.toHaveBeenCalled();

    f.http.verify();
  });

  it('shares one startup operation across repeated callers', async () => {
    const f = setup('CONTEXT_REQUIRED');

    const first = f.startup.initialize();
    const second = f.startup.initialize();

    expect(first).toBe(second);

    await Promise.all([first, second]);

    expect(f.inspect).toHaveBeenCalledTimes(1);
    expect(f.runExclusiveSessionOperation).toHaveBeenCalledTimes(1);
    expect(f.restoreSession).not.toHaveBeenCalled();

    f.http.verify();
  });
});
