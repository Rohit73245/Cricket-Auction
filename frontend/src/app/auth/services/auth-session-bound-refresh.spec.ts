import {
  HttpErrorResponse,
  provideHttpClient,
} from '@angular/common/http';

import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';

import { TestBed } from '@angular/core/testing';

import {
  firstValueFrom,
  of,
  Subject,
  throwError,
} from 'rxjs';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AUTH_API_BASE_URL,
} from '../config/auth-api.config';

import type {
  AccessCredentialsResponse,
  OwnAccountResponse,
} from '../models/auth.models';

import {
  AuthStateService,
} from '../state/auth-state.service';

import { AuthApiService } from './auth-api.service';

import {
  AuthSessionService,
} from './auth-session.service';

const NOW = Date.parse(
  '2026-12-11T12:00:00.000Z',
);

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const OTHER_USER_ID =
  '22222222-2222-4222-8222-222222222222';

const ACCOUNT: OwnAccountResponse = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: true,
  createdAt: '2026-12-11T12:00:00.000Z',
  updatedAt: '2026-12-11T12:00:00.000Z',
};

const CREDENTIALS: AccessCredentialsResponse = {
  userId: USER_ID,
  accessToken: 'fixture.header.signature',
  tokenType: 'Bearer',
  expiresIn: 900,
};

const REFRESHED: AccessCredentialsResponse = {
  ...CREDENTIALS,
  accessToken: 'refreshed.header.signature',
};

const NEW_CREDENTIALS: AccessCredentialsResponse = {
  ...CREDENTIALS,
  accessToken: 'newsession.header.signature',
};

describe('Session-bound refresh security', () => {
  let state: AuthStateService;
  let session: AuthSessionService;

  const api = {
    refresh: vi.fn(),
    refreshBound: vi.fn(),
    me: vi.fn(),
  };

  beforeEach(() => {
    vi.resetAllMocks();

    vi.spyOn(Date, 'now').mockReturnValue(NOW);

    api.refresh.mockReturnValue(of(REFRESHED));
    api.refreshBound.mockReturnValue(of(REFRESHED));
    api.me.mockReturnValue(of(ACCOUNT));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
      ],
    });

    state = TestBed.inject(AuthStateService);
    session = TestBed.inject(AuthSessionService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function establish(
    credentials = CREDENTIALS,
  ): void {
    const generation = state.beginAuthentication();

    expect(
      state.establishSession(
        generation,
        credentials,
        ACCOUNT,
        Date.now(),
      ),
    ).toBe(true);
  }

  it('uses only cookie refresh for initial restoration', async () => {
    expect(
      await session.restoreSession(),
    ).toEqual({ kind: 'AUTHENTICATED' });

    expect(api.refresh).toHaveBeenCalledTimes(1);
    expect(api.refresh).toHaveBeenCalledWith();
    expect(api.refreshBound).not.toHaveBeenCalled();

    expect(api.me).toHaveBeenCalledWith(
      REFRESHED.accessToken,
    );
  });

  it('binds established refresh to retained access evidence', async () => {
    establish();

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'AUTHENTICATED' });

    expect(api.refreshBound).toHaveBeenCalledTimes(1);

    expect(api.refreshBound).toHaveBeenCalledWith(
      CREDENTIALS.accessToken,
    );

    expect(api.refresh).not.toHaveBeenCalled();
    expect(api.me).not.toHaveBeenCalled();

    expect(state.getAccessToken()).toBe(
      REFRESHED.accessToken,
    );
  });

  it('retains expired evidence without authorizing protected access', async () => {
    establish();

    vi.mocked(Date.now).mockReturnValue(
      NOW + 901_000,
    );

    expect(state.getAccessToken()).toBeNull();

    expect(state.getAccessTokenForRefresh()).toBe(
      CREDENTIALS.accessToken,
    );

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'AUTHENTICATED' });

    expect(api.refreshBound).toHaveBeenCalledWith(
      CREDENTIALS.accessToken,
    );

    expect(api.refresh).not.toHaveBeenCalled();
  });

  it('uses bound refresh when restoring an expired established session', async () => {
    establish();

    vi.mocked(Date.now).mockReturnValue(
      NOW + 901_000,
    );

    expect(
      await session.restoreSession(),
    ).toEqual({ kind: 'AUTHENTICATED' });

    expect(api.refreshBound).toHaveBeenCalledTimes(1);

    expect(api.refreshBound).toHaveBeenCalledWith(
      CREDENTIALS.accessToken,
    );

    expect(api.refresh).not.toHaveBeenCalled();
  });

  it('does not send refresh requests without signed evidence', async () => {
    establish();

    vi.spyOn(
      state,
      'getAccessTokenForRefresh',
    ).mockReturnValue(null);

    const result = await session.refreshSession();

    expect(result.kind).not.toBe('AUTHENTICATED');

    expect(api.refreshBound).not.toHaveBeenCalled();
    expect(api.refresh).not.toHaveBeenCalled();
    expect(api.me).not.toHaveBeenCalled();
  });

  it.each([
    0, 400, 401, 403, 409, 429, 500, 503,
  ])(
    'never falls back to cookie-only refresh after HTTP %s',
    async (status) => {
      establish();

      api.refreshBound.mockReturnValue(
        throwError(
          () => new HttpErrorResponse({ status }),
        ),
      );

      const result = await session.refreshSession();

      expect(result.kind).not.toBe('AUTHENTICATED');

      expect(api.refreshBound).toHaveBeenCalledTimes(1);

      expect(api.refreshBound).toHaveBeenCalledWith(
        CREDENTIALS.accessToken,
      );

      expect(api.refresh).not.toHaveBeenCalled();
      expect(api.me).not.toHaveBeenCalled();
    },
  );

  it('rejects refreshed credentials for another account', async () => {
    establish();

    api.refreshBound.mockReturnValue(
      of({
        ...REFRESHED,
        userId: OTHER_USER_ID,
      }),
    );

    const result = await session.refreshSession();

    expect(result.kind).not.toBe('AUTHENTICATED');

    expect(state.account()?.id).not.toBe(
      OTHER_USER_ID,
    );

    expect(state.getAccessToken()).not.toBe(
      REFRESHED.accessToken,
    );

    expect(api.refresh).not.toHaveBeenCalled();
  });

  it('preserves newer credentials after a superseded bound response', async () => {
    establish();

    const response =
      new Subject<AccessCredentialsResponse>();

    api.refreshBound.mockReturnValue(response);

    const pending = session.refreshSession();

    await vi.waitFor(() => {
      expect(api.refreshBound).toHaveBeenCalledTimes(1);

      expect(api.refreshBound).toHaveBeenCalledWith(
        CREDENTIALS.accessToken,
      );
    });

    establish(NEW_CREDENTIALS);

    response.next(REFRESHED);
    response.complete();

    expect(await pending).toEqual({
      kind: 'SUPERSEDED',
    });

    expect(state.getAccessToken()).toBe(
      NEW_CREDENTIALS.accessToken,
    );

    expect(api.refresh).not.toHaveBeenCalled();
  });

  it('uses newly issued evidence on the next successful refresh', async () => {
    establish();

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'AUTHENTICATED' });

    api.refreshBound.mockReturnValue(
      of(NEW_CREDENTIALS),
    );

    expect(
      await session.refreshSession(),
    ).toEqual({ kind: 'AUTHENTICATED' });

    expect(api.refreshBound).toHaveBeenNthCalledWith(
      1,
      CREDENTIALS.accessToken,
    );

    expect(api.refreshBound).toHaveBeenNthCalledWith(
      2,
      REFRESHED.accessToken,
    );

    expect(api.refresh).not.toHaveBeenCalled();
  });
});

describe('Bound refresh HTTP transport', () => {
  const BASE =
    'https://api.example.invalid/api/v1/auth';

  let api: AuthApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AUTH_API_BASE_URL,
          useValue: BASE,
        },
      ],
    });

    api = TestBed.inject(AuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  it('sends signed evidence and cookie credentials to refresh', async () => {
    const pending = firstValueFrom(
      api.refreshBound(CREDENTIALS.accessToken),
    );

    const request = http.expectOne(
      `${BASE}/refresh`,
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();

    expect(request.request.withCredentials).toBe(true);

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${CREDENTIALS.accessToken}`);

    request.flush(REFRESHED);

    expect(await pending).toEqual(REFRESHED);
  });

  it('keeps initial cookie-only restoration unbound', async () => {
    const pending = firstValueFrom(api.refresh());

    const request = http.expectOne(
      `${BASE}/refresh`,
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();

    expect(request.request.withCredentials).toBe(true);

    expect(
      request.request.headers.has('Authorization'),
    ).toBe(false);

    request.flush(REFRESHED);

    expect(await pending).toEqual(REFRESHED);
  });
});
