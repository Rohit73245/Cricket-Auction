import { TestBed } from '@angular/core/testing';

import { HttpErrorResponse } from '@angular/common/http';

import {
  of,
  throwError,
  Subject,
  EMPTY,
} from 'rxjs';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthApiService } from './auth-api.service';

import { AuthStateService } from '../state/auth-state.service';

import {
  SessionValidationRestrictionService,
} from './session-validation-restriction.service';

import {
  SessionReconciliationService,
} from './session-reconciliation.service';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const OTHER_USER_ID =
  '22222222-2222-4222-8222-222222222222';

const ACCOUNT = {
  id: USER_ID,
  fullName: 'Test User',
  username: 'test_user',
  email: 'test@example.com',
  emailVerified: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('SessionReconciliationService', () => {
  let service: SessionReconciliationService;

  let state: AuthStateService;

  let restriction: SessionValidationRestrictionService;

  let lifecycle: number | null;

  let generation: number;

  let account: typeof ACCOUNT | null;

  let token: string | null;

  const api = {
    me: vi.fn(),
    refresh: vi.fn(),
    refreshBound: vi.fn(),
    logout: vi.fn(),
  };

  const clearSession = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();

    lifecycle = 10;
    generation = 10;
    account = ACCOUNT;
    token = 'test-access-token';

    api.me.mockReturnValue(of(ACCOUNT));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
        {
          provide: AuthStateService,
          useValue: {
            getSessionLifecycleId: () => lifecycle,
            getGeneration: () => generation,
            account: () => account,
            getAccessToken: () => token,
            clearSession,
          },
        },
      ],
    });

    service = TestBed.inject(
      SessionReconciliationService,
    );

    state = TestBed.inject(AuthStateService);

    restriction = TestBed.inject(
      SessionValidationRestrictionService,
    );
  });

  it('preserves a matching valid session', async () => {
    expect(await service.reconcileCurrentSession())
      .toBe('PRESERVED');

    expect(api.me)
      .toHaveBeenCalledExactlyOnceWith(token);

    expect(restriction.isRestricted(lifecycle))
      .toBe(false);

    expect(clearSession).not.toHaveBeenCalled();
  });

  it('does not validate an anonymous session', async () => {
    lifecycle = null;
    account = null;
    token = null;

    expect(await service.reconcileCurrentSession())
      .toBe('NO_SESSION');

    expect(api.me).not.toHaveBeenCalled();
  });

  it('restricts expired credentials without refreshing', async () => {
    token = null;

    expect(await service.reconcileCurrentSession())
      .toBe('RESTRICTED');

    expect(api.me).not.toHaveBeenCalled();

    expect(restriction.isRestricted(lifecycle))
      .toBe(true);

    expect(api.refresh).not.toHaveBeenCalled();
    expect(api.refreshBound).not.toHaveBeenCalled();
  });

  it.each([0, 400, 401, 403, 409, 429, 500, 503])(
    'preserves restriction after HTTP %s',
    async status => {
      api.me.mockReturnValue(
        throwError(() => new HttpErrorResponse({
          status,
        })),
      );

      expect(await service.reconcileCurrentSession())
        .toBe('RESTRICTED');

      expect(restriction.isRestricted(lifecycle))
        .toBe(true);

      expect(clearSession).not.toHaveBeenCalled();
      expect(api.me).toHaveBeenCalledTimes(1);
      expect(api.refresh).not.toHaveBeenCalled();
      expect(api.refreshBound).not.toHaveBeenCalled();
      expect(api.logout).not.toHaveBeenCalled();
    },
  );

  it('rejects a different account response', async () => {
    api.me.mockReturnValue(of({
      ...ACCOUNT,
      id: OTHER_USER_ID,
    }));

    expect(await service.reconcileCurrentSession())
      .toBe('RESTRICTED');

    expect(restriction.isRestricted(lifecycle))
      .toBe(true);

    expect(state.account()?.id).toBe(USER_ID);
  });

  it.each([null, {}, [], { id: USER_ID }])(
    'rejects malformed account response %#',
    async response => {
      api.me.mockReturnValue(of(response));

      expect(await service.reconcileCurrentSession())
        .toBe('RESTRICTED');

      expect(restriction.isRestricted(lifecycle))
        .toBe(true);
    },
  );

  it('handles an empty transport response', async () => {
    api.me.mockReturnValue(EMPTY);

    expect(await service.reconcileCurrentSession())
      .toBe('RESTRICTED');
  });

  it('handles a synchronous transport exception', async () => {
    api.me.mockImplementation(() => {
      throw new Error('Unavailable');
    });

    expect(await service.reconcileCurrentSession())
      .toBe('RESTRICTED');
  });

  it('restricts protected access while validation is pending', async () => {
    const response = new Subject<typeof ACCOUNT>();

    api.me.mockReturnValue(response);

    const pending = service.reconcileCurrentSession();

    expect(restriction.isRestricted(lifecycle))
      .toBe(true);

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toBe('PRESERVED');
  });

  it('preserves a newer authentication lifecycle', async () => {
    const response = new Subject<typeof ACCOUNT>();

    api.me.mockReturnValue(response);

    const pending = service.reconcileCurrentSession();

    lifecycle = 20;
    generation = 20;

    account = {
      ...ACCOUNT,
      id: OTHER_USER_ID,
    };

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toBe('SUPERSEDED');

    expect(restriction.isRestricted(lifecycle))
      .toBe(false);

    expect(state.account()?.id).toBe(OTHER_USER_ID);

    expect(clearSession).not.toHaveBeenCalled();
  });

  it('preserves restriction after a generation change', async () => {
    const response = new Subject<typeof ACCOUNT>();

    api.me.mockReturnValue(response);

    const pending = service.reconcileCurrentSession();

    generation++;

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toBe('SUPERSEDED');

    expect(restriction.isRestricted(lifecycle))
      .toBe(true);
  });

  it('does not release a newer restriction revision', async () => {
    const response = new Subject<typeof ACCOUNT>();

    api.me.mockReturnValue(response);

    const pending = service.reconcileCurrentSession();

    const newer = restriction.restrict(10, 10);

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toBe('RESTRICTED');

    expect(restriction.restriction()).toBe(newer);
  });

  it('does not release restriction if credentials expire during validation', async () => {
    const response = new Subject<typeof ACCOUNT>();

    api.me.mockReturnValue(response);

    const pending = service.reconcileCurrentSession();

    token = null;

    response.next(ACCOUNT);
    response.complete();

    expect(await pending).toBe('RESTRICTED');

    expect(restriction.isRestricted(lifecycle))
      .toBe(true);
  });

  it('allows explicit successful revalidation', async () => {
    api.me.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({
        status: 503,
      })),
    );

    expect(await service.reconcileCurrentSession())
      .toBe('RESTRICTED');

    expect(await service.reconcileCurrentSession())
      .toBe('PRESERVED');

    expect(restriction.isRestricted(lifecycle))
      .toBe(false);

    expect(api.me).toHaveBeenCalledTimes(2);
  });
});
