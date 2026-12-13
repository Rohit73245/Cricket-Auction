import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthStateService } from '../state/auth-state.service';
import { AuthStartupService } from '../services/auth-startup.service';
import { resolveAuthDestination } from './auth-destination.policy';
import { AuthNavigationService } from './auth-navigation.service';

function deferredNavigation() {
  let resolve!: (value: boolean) => void;
  let reject!: (reason: unknown) => void;

  const promise = new Promise<boolean>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe('AuthNavigationService', () => {
  const lifecycleId = 7;

  let service: AuthNavigationService;

  let startupStatus: string;
  let authenticated: boolean;
  let account: object | null;
  let currentLifecycleId: number;

  const navigateByUrl = vi.fn<
    (url: string, options: { replaceUrl: boolean }) =>
      Promise<boolean>
  >();

  const startup = {
    status: vi.fn(() => startupStatus),
  };

  const state = {
    isAuthenticated: vi.fn(() => authenticated),
    account: vi.fn(() => account),
    getSessionLifecycleId: vi.fn(() => currentLifecycleId),
  };

  beforeEach(() => {
    vi.clearAllMocks();

    startupStatus = 'COMPLETED';
    authenticated = true;
    account = { id: 'synthetic-account' };
    currentLifecycleId = lifecycleId;

    navigateByUrl.mockReset();
    navigateByUrl.mockResolvedValue(true);

    TestBed.configureTestingModule({
      providers: [
        AuthNavigationService,
        {
          provide: Router,
          useValue: { navigateByUrl },
        },
        {
          provide: AuthStateService,
          useValue: state,
        },
        {
          provide: AuthStartupService,
          useValue: startup,
        },
      ],
    });

    service = TestBed.inject(AuthNavigationService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  describe('startup and authentication protection', () => {
    it.each([
      'PENDING',
      'IDLE',
      'RUNNING',
      'FAILED',
      '',
    ])('blocks incomplete startup: %s', async (status) => {
      startupStatus = status;

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NOT_READY');

      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('blocks unauthenticated state', async () => {
      authenticated = false;

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NOT_AUTHENTICATED');

      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('blocks missing account information', async () => {
      account = null;

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NOT_AUTHENTICATED');

      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('allows navigation after startup becomes ready', async () => {
      startupStatus = 'RUNNING';

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NOT_READY');

      startupStatus = 'COMPLETED';

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NAVIGATED');

      expect(navigateByUrl).toHaveBeenCalledTimes(1);
    });
  });

  describe('session lifecycle protection', () => {
    it.each([
      0,
      -1,
      6,
      8,
      7.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ])('rejects invalid or obsolete lifecycle: %s', async (id) => {
      await expect(
        service.navigateAfterAuthentication('/home', id),
      ).resolves.toBe('STALE_SESSION');

      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('rejects a runtime string lifecycle ID', async () => {
      await expect(
        service.navigateAfterAuthentication(
          '/home',
          '7' as unknown as number,
        ),
      ).resolves.toBe('STALE_SESSION');

      expect(navigateByUrl).not.toHaveBeenCalled();
    });

    it('allows the current lifecycle', async () => {
      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NAVIGATED');

      expect(navigateByUrl).toHaveBeenCalledTimes(1);
    });

    it('rejects an operation from a replaced session', async () => {
      currentLifecycleId = 8;

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('STALE_SESSION');

      expect(navigateByUrl).not.toHaveBeenCalled();
    });
  });

  describe('destination policy integration', () => {
    it.each([
      '/home',
      '/player-stats',
      '/login',
      '/register',
      'https://example.invalid',
      '//example.invalid',
      'javascript:alert(1)',
      '/%2f%2fexample.invalid',
      '/home?returnUrl=https://example.invalid',
      '',
      null,
      undefined,
      123,
      {},
      [],
    ])('uses the destination policy for %j', async (destination) => {
      const expected = resolveAuthDestination(destination);

      await expect(
        service.navigateAfterAuthentication(
          destination,
          lifecycleId,
        ),
      ).resolves.toBe('NAVIGATED');

      expect(navigateByUrl).toHaveBeenCalledExactlyOnceWith(
        expected,
        { replaceUrl: true },
      );
    });

    it('replaces the authentication browser history entry', async () => {
      await service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      expect(navigateByUrl).toHaveBeenCalledWith(
        resolveAuthDestination('/home'),
        { replaceUrl: true },
      );
    });
  });

  describe('router failure and recovery', () => {
    it('returns FAILED when the router returns false', async () => {
      navigateByUrl.mockResolvedValueOnce(false);

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('FAILED');
    });

    it('handles rejected navigation promises', async () => {
      navigateByUrl.mockRejectedValueOnce(
        new Error('Synthetic navigation failure'),
      );

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('FAILED');
    });

    it('handles synchronous router exceptions', async () => {
      navigateByUrl.mockImplementationOnce(() => {
        throw new Error('Synthetic router exception');
      });

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('FAILED');
    });

    it('allows retry after a false result', async () => {
      navigateByUrl.mockResolvedValueOnce(false);

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('FAILED');

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NAVIGATED');

      expect(navigateByUrl).toHaveBeenCalledTimes(2);
    });

    it('allows retry after rejection', async () => {
      navigateByUrl.mockRejectedValueOnce(
        new Error('Synthetic failure'),
      );

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('FAILED');

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NAVIGATED');

      expect(navigateByUrl).toHaveBeenCalledTimes(2);
    });

    it('allows retry after a synchronous exception', async () => {
      navigateByUrl.mockImplementationOnce(() => {
        throw new Error('Synthetic failure');
      });

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('FAILED');

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NAVIGATED');
    });
  });

  describe('concurrent navigation protection', () => {
    it('blocks duplicate overlapping navigation', async () => {
      const pending = deferredNavigation();
      navigateByUrl.mockReturnValueOnce(pending.promise);

      const first = service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('IN_PROGRESS');

      expect(navigateByUrl).toHaveBeenCalledTimes(1);

      pending.resolve(true);

      await expect(first).resolves.toBe('NAVIGATED');
    });

    it('blocks a different destination during pending navigation', async () => {
      const pending = deferredNavigation();
      navigateByUrl.mockReturnValueOnce(pending.promise);

      const first = service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      await expect(
        service.navigateAfterAuthentication(
          '/player-stats',
          lifecycleId,
        ),
      ).resolves.toBe('IN_PROGRESS');

      expect(navigateByUrl).toHaveBeenCalledTimes(1);

      pending.resolve(true);

      await expect(first).resolves.toBe('NAVIGATED');
    });

    it('releases the concurrency lock after successful navigation', async () => {
      const pending = deferredNavigation();
      navigateByUrl.mockReturnValueOnce(pending.promise);

      const first = service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      pending.resolve(true);

      await expect(first).resolves.toBe('NAVIGATED');

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NAVIGATED');

      expect(navigateByUrl).toHaveBeenCalledTimes(2);
    });

    it('releases the concurrency lock after rejected navigation', async () => {
      const pending = deferredNavigation();
      navigateByUrl.mockReturnValueOnce(pending.promise);

      const first = service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('IN_PROGRESS');

      pending.reject(new Error('Synthetic failure'));

      await expect(first).resolves.toBe('FAILED');

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('NAVIGATED');
    });
  });

  describe('session changes during navigation', () => {
    it.each([true, false])(
      'detects logout before router result %s',
      async (result) => {
        const pending = deferredNavigation();
        navigateByUrl.mockReturnValueOnce(pending.promise);

        const operation = service.navigateAfterAuthentication(
          '/home',
          lifecycleId,
        );

        authenticated = false;
        account = null;
        currentLifecycleId = 8;

        pending.resolve(result);

        await expect(operation).resolves.toBe('STALE_SESSION');
      },
    );

    it.each([true, false])(
      'detects session replacement before router result %s',
      async (result) => {
        const pending = deferredNavigation();
        navigateByUrl.mockReturnValueOnce(pending.promise);

        const operation = service.navigateAfterAuthentication(
          '/home',
          lifecycleId,
        );

        currentLifecycleId = 8;
        account = { id: 'replacement-account' };

        pending.resolve(result);

        await expect(operation).resolves.toBe('STALE_SESSION');
      },
    );

    it('detects logout when pending navigation rejects', async () => {
      const pending = deferredNavigation();
      navigateByUrl.mockReturnValueOnce(pending.promise);

      const operation = service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      authenticated = false;
      account = null;
      currentLifecycleId = 8;

      pending.reject(new Error('Synthetic failure'));

      await expect(operation).resolves.toBe('STALE_SESSION');
    });

    it('detects session replacement when navigation rejects', async () => {
      const pending = deferredNavigation();
      navigateByUrl.mockReturnValueOnce(pending.promise);

      const operation = service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      currentLifecycleId = 8;

      pending.reject(new Error('Synthetic failure'));

      await expect(operation).resolves.toBe('STALE_SESSION');
    });

    it('allows the replacement session to navigate after settlement', async () => {
      const pending = deferredNavigation();
      navigateByUrl.mockReturnValueOnce(pending.promise);

      const oldOperation = service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      currentLifecycleId = 8;

      pending.resolve(true);

      await expect(oldOperation).resolves.toBe('STALE_SESSION');

      await expect(
        service.navigateAfterAuthentication('/home', 8),
      ).resolves.toBe('NAVIGATED');

      expect(navigateByUrl).toHaveBeenCalledTimes(2);
    });

    it('does not treat a same-session account update as replacement', async () => {
      const pending = deferredNavigation();
      navigateByUrl.mockReturnValueOnce(pending.promise);

      const operation = service.navigateAfterAuthentication(
        '/home',
        lifecycleId,
      );

      account = {
        id: 'synthetic-account',
        fullName: 'Updated Name',
      };

      pending.resolve(true);

      await expect(operation).resolves.toBe('NAVIGATED');
    });
  });

  describe('authentication state preservation', () => {
    it.each([true, false])(
      'preserves account and lifecycle after router result %s',
      async (result) => {
        const originalAccount = account;

        navigateByUrl.mockResolvedValueOnce(result);

        await service.navigateAfterAuthentication(
          '/home',
          lifecycleId,
        );

        expect(authenticated).toBe(true);
        expect(account).toBe(originalAccount);
        expect(currentLifecycleId).toBe(lifecycleId);
        expect(startupStatus).toBe('COMPLETED');
      },
    );

    it('preserves authentication after router rejection', async () => {
      const originalAccount = account;

      navigateByUrl.mockRejectedValueOnce(
        new Error('Synthetic failure'),
      );

      await expect(
        service.navigateAfterAuthentication('/home', lifecycleId),
      ).resolves.toBe('FAILED');

      expect(authenticated).toBe(true);
      expect(account).toBe(originalAccount);
      expect(currentLifecycleId).toBe(lifecycleId);
    });
  });
});
