import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import {
  APP_INITIALIZER,
} from '@angular/core';

import { TestBed } from '@angular/core/testing';

import { appConfig } from '../../app.config';

import {
  AuthSessionService,
  type SessionOperationResult,
} from './auth-session.service';

import {
  AuthStartupService,
} from './auth-startup.service';

describe('Authentication startup integration', () => {
  const restoreSession = vi.fn<
    () => Promise<SessionOperationResult>
  >();

  beforeEach(() => {
    restoreSession.mockReset();

    restoreSession.mockResolvedValue({
      kind: 'ANONYMOUS',
    });

    TestBed.configureTestingModule({
      providers: [
        ...appConfig.providers,
        // This suite retains the original legacy compatibility contract.
        {
          provide: PRODUCTION_COORDINATED_AUTH,
          useValue: false,
        },
        {
          provide: AuthStartupService,
          useClass: AuthStartupService,
        },
        {
          provide: AuthSessionService,
          useValue: { restoreSession },
        },
      ],
    });
  });

  it('registers one application initializer', () => {
    const initializers =
      TestBed.inject(APP_INITIALIZER);

    expect(initializers).toHaveLength(1);
  });

  it('starts restoration without returning a promise', async () => {
    let resolve!: (
      result: SessionOperationResult,
    ) => void;

    restoreSession.mockImplementation(
      () => new Promise((done) => {
        resolve = done;
      }),
    );

    const startup =
      TestBed.inject(AuthStartupService);

    const initializers =
      TestBed.inject(APP_INITIALIZER);

    const result = TestBed.runInInjectionContext(
      () => initializers[0](),
    );

    expect(result).toBeUndefined();

    await vi.waitFor(() => {
      expect(restoreSession)
        .toHaveBeenCalledTimes(1);
    });

    expect(startup.status()).toBe('RUNNING');

    resolve({ kind: 'ANONYMOUS' });

    await startup.initialize();

    expect(startup.status()).toBe('COMPLETED');
  });

  it('shares restoration across initializer invocations', async () => {
    restoreSession.mockResolvedValue({
      kind: 'AUTHENTICATED',
    });

    const startup =
      TestBed.inject(AuthStartupService);

    const initializers =
      TestBed.inject(APP_INITIALIZER);

    TestBed.runInInjectionContext(() => {
      initializers[0]();
      initializers[0]();
    });

    expect(await startup.initialize()).toEqual({
      kind: 'AUTHENTICATED',
    });

    expect(restoreSession)
      .toHaveBeenCalledTimes(1);
  });

  it('handles unavailable authentication without retrying', async () => {
    restoreSession.mockRejectedValue(
      new Error('Authentication unavailable'),
    );

    const startup =
      TestBed.inject(AuthStartupService);

    const initializers =
      TestBed.inject(APP_INITIALIZER);

    TestBed.runInInjectionContext(() => {
      initializers[0]();
    });

    expect(await startup.initialize()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(startup.status()).toBe('COMPLETED');

    expect(restoreSession)
      .toHaveBeenCalledTimes(1);
  });
});
