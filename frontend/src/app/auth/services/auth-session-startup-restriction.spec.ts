import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { Subject } from 'rxjs';

import { AuthApiService } from './auth-api.service';
import { AuthSessionService } from './auth-session.service';

import { SessionValidationRestrictionService } from './session-validation-restriction.service';

import { AuthStateService } from '../state/auth-state.service';

import { BrowserRevocationRestriction } from '../coordination/browser-revocation-restriction.service';

describe('legacy session startup restriction', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function fixture(initialStatus: 'UNINITIALIZED' | 'AUTHENTICATED' = 'UNINITIALIZED') {
    let status: string = initialStatus;
    let generation = 1;

    const response = new Subject<unknown>();

    const api = {
      refresh: vi.fn(() => response),
      refreshBound: vi.fn(() => response),
      me: vi.fn(),
    };

    const state = {
      status: vi.fn(() => status),

      getGeneration: vi.fn(() => generation),

      isCurrentGeneration: vi.fn((expected: number) => expected === generation),

      getAccessTokenForRefresh: vi.fn(() => 'test-signed-evidence'),

      getSessionLifecycleId: vi.fn(() => (status === 'AUTHENTICATED' ? 9 : null)),

      beginRestoration: vi.fn(() => {
        status = 'RESTORING';
        return generation;
      }),

      finishAsAnonymous: vi.fn((expected: number) => {
        if (expected === generation) {
          status = 'ANONYMOUS';
        }
      }),

      establishSession: vi.fn(),

      replaceCredentials: vi.fn(),

      account: vi.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
        {
          provide: AuthStateService,
          useValue: state,
        },
        {
          provide: SessionValidationRestrictionService,
          useValue: {
            isRestricted: vi.fn(() => false),
          },
        },
      ],
    });

    const restriction = TestBed.inject(BrowserRevocationRestriction);

    const session = TestBed.inject(AuthSessionService);

    const restrict = () => restriction.beginStartupInspection(() => 0n);

    return {
      api,
      state,
      response,
      restriction,
      session,
      restrict,

      supersede() {
        generation++;
        status = 'AUTHENTICATED';
      },
    };
  }

  it('blocks legacy restoration while startup is restricted', async () => {
    const f = fixture();

    f.restrict();

    expect(await f.session.restoreSession()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.refresh).not.toHaveBeenCalled();
    expect(f.state.beginRestoration).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('blocks legacy refresh while startup is restricted', async () => {
    const f = fixture('AUTHENTICATED');

    f.restrict();

    expect(await f.session.refreshSession()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.refreshBound).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('rechecks the restriction before deferred restoration', async () => {
    const f = fixture();

    const operation = f.session.restoreSession();

    f.restrict();

    expect(await operation).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.refresh).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).toHaveBeenCalledWith(1);
    expect(f.state.establishSession).not.toHaveBeenCalled();
  });

  it('rechecks the restriction before deferred refresh', async () => {
    const f = fixture('AUTHENTICATED');

    const operation = f.session.refreshSession();

    f.restrict();

    expect(await operation).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.refreshBound).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });

  it('preserves a newer session before deferred restoration', async () => {
    const f = fixture();

    const operation = f.session.restoreSession();

    f.restrict();
    f.supersede();

    expect(await operation).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(f.api.refresh).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
  });

  it('does not adopt an already-transmitted restoration result', async () => {
    const f = fixture();

    const operation = f.session.restoreSession();

    await Promise.resolve();

    expect(f.api.refresh).toHaveBeenCalledTimes(1);

    f.restrict();

    f.response.next({});

    expect(await operation).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.me).not.toHaveBeenCalled();
    expect(f.state.establishSession).not.toHaveBeenCalled();
  });

  it('does not adopt or automatically repeat an already-transmitted refresh', async () => {
    const f = fixture('AUTHENTICATED');

    const operation = f.session.refreshSession();

    await Promise.resolve();

    expect(f.api.refreshBound).toHaveBeenCalledTimes(1);

    const inspection = f.restrict();

    f.response.next({});

    expect(await operation).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();

    expect(f.restriction.confirmStartupInspection(inspection)).toBe(true);

    expect(await f.session.refreshSession()).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.api.refreshBound).toHaveBeenCalledTimes(1);
  });

  it('does not clear an authenticated session when a restricted refresh rejects', async () => {
    const f = fixture('AUTHENTICATED');

    const operation = f.session.refreshSession();

    await Promise.resolve();

    f.restrict();

    f.response.error(new Error('Unconfirmed response'));

    expect(await operation).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(f.state.finishAsAnonymous).not.toHaveBeenCalled();
    expect(f.state.replaceCredentials).not.toHaveBeenCalled();
  });
});
