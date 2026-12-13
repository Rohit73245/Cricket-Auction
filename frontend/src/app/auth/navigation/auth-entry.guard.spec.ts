import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot,
  provideRouter,
} from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthStartupService } from '../services/auth-startup.service';
import { AuthStateService } from '../state/auth-state.service';
import { authEntryGuard } from './auth-entry.guard';

describe('Authentication entry guard', () => {
  const initialize = vi.fn();
  const isAuthenticated = vi.fn();

  beforeEach(() => {
    initialize.mockReset();
    initialize.mockResolvedValue({ kind: 'ANONYMOUS' });

    isAuthenticated.mockReset();
    isAuthenticated.mockReturnValue(false);

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuthStartupService,
          useValue: { initialize },
        },
        {
          provide: AuthStateService,
          useValue: { isAuthenticated },
        },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  function execute() {
    return TestBed.runInInjectionContext(() =>
      authEntryGuard(
        {} as ActivatedRouteSnapshot,
        {} as RouterStateSnapshot,
      ),
    );
  }

  it('allows anonymous users to enter', async () => {
    expect(await execute()).toBe(true);
    expect(initialize).toHaveBeenCalledTimes(1);
  });

  it('redirects authenticated users to home', async () => {
    isAuthenticated.mockReturnValue(true);

    const result = await execute();

    expect(result).toEqual(
      TestBed.inject(Router).parseUrl('/'),
    );
  });

  it('waits for startup before checking authentication', async () => {
    let complete!: (value: unknown) => void;

    initialize.mockReturnValueOnce(
      new Promise(resolve => {
        complete = resolve;
      }),
    );

    const result = execute();

    expect(isAuthenticated).not.toHaveBeenCalled();

    isAuthenticated.mockReturnValue(true);
    complete({ kind: 'AUTHENTICATED' });

    expect(await result).toEqual(
      TestBed.inject(Router).parseUrl('/'),
    );
  });

  it('does not treat an unavailable startup as authenticated', async () => {
    initialize.mockResolvedValueOnce({
      kind: 'UNAVAILABLE',
    });

    expect(await execute()).toBe(true);
  });

  it('uses current session state rather than stale startup outcome', async () => {
    initialize.mockResolvedValueOnce({
      kind: 'AUTHENTICATED',
    });

    isAuthenticated.mockReturnValue(false);

    expect(await execute()).toBe(true);
  });

  it('redirects a current authenticated session despite an older anonymous outcome', async () => {
    initialize.mockResolvedValueOnce({
      kind: 'ANONYMOUS',
    });

    isAuthenticated.mockReturnValue(true);

    expect(await execute()).toEqual(
      TestBed.inject(Router).parseUrl('/'),
    );
  });
});
