import { PRODUCTION_COORDINATED_AUTH } from '../config/production-coordinated-auth.config';

import {
  HttpClient,
  HttpHeaders,
} from '@angular/common/http';

import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';

import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';

import { appConfig } from '../../app.config';

import {
  AUTH_API_BASE_URL,
} from '../config/auth-api.config';

import {
  AuthSessionService,
  type SessionOperationResult,
} from '../services/auth-session.service';

import {
  AuthStartupService,
} from '../services/auth-startup.service';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  authenticatedRequestContext,
} from './auth-request.context';

describe('Application authentication HTTP integration', () => {
  const ORIGIN = 'https://api.example.invalid';

  const BASE = `${ORIGIN}/api/v1/auth`;

  const AUCTIONS = `${ORIGIN}/api/v1/auctions`;

  const PLAYERS = `${ORIGIN}/api/v1/players`;

  const TOKEN = 'fixture.header.signature';

  let http: HttpClient;

  let controller: HttpTestingController;

  let lifecycle: number | null;

  let token: string | null;

  let status:
    | 'AUTHENTICATED'
    | 'ANONYMOUS'
    | 'RESTORING'
    | 'UNINITIALIZED';

  const session = {
    restoreSession:
      vi.fn<() => Promise<SessionOperationResult>>(),

    getValidAccessToken:
      vi.fn<() => Promise<string | null>>(),

    isExclusiveOperationPending:
      vi.fn<() => boolean>(),
  };

  beforeEach(() => {
    lifecycle = 1;
    token = TOKEN;
    status = 'AUTHENTICATED';

    session.restoreSession.mockReset();

    session.restoreSession.mockResolvedValue({
      kind: 'AUTHENTICATED',
    });

    session.getValidAccessToken.mockReset();

    session.getValidAccessToken
      .mockResolvedValue(TOKEN);

    session.isExclusiveOperationPending
      .mockReset();

    session.isExclusiveOperationPending
      .mockReturnValue(false);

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
        provideHttpClientTesting(),

        {
          provide: AUTH_API_BASE_URL,
          useValue: BASE,
        },

        {
          provide: AuthSessionService,
          useValue: session,
        },

        {
          provide: AuthStateService,
          useValue: {
            status: () => status,

            getSessionLifecycleId:
              () => lifecycle,

            getAccessToken:
              () => token,
          },
        },
      ],
    });

    http = TestBed.inject(HttpClient);

    controller = TestBed.inject(
      HttpTestingController,
    );
  });

  afterEach(async () => {
    await TestBed.inject(
      AuthStartupService,
    ).initialize();

    controller.verify();
  });

  it('preserves startup initialization', async () => {
    const startup = TestBed.inject(
      AuthStartupService,
    );

    expect(
      await startup.initialize(),
    ).toEqual({
      kind: 'AUTHENTICATED',
    });

    expect(
      session.restoreSession,
    ).toHaveBeenCalledTimes(1);

    expect(startup.status()).toBe('COMPLETED');
  });

  it('registers the interceptor through application configuration', async () => {
    const result = firstValueFrom(
      http.get(AUCTIONS, {
        context: authenticatedRequestContext(),
      }),
    );

    const request = await vi.waitFor(() =>
      controller.expectOne(AUCTIONS),
    );

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${TOKEN}`);

    expect(request.request.redirect).toBe('error');

    expect(
      request.request.withCredentials,
    ).toBe(false);

    request.flush({ success: true });

    expect(await result).toEqual({
      success: true,
    });

    expect(
      session.getValidAccessToken,
    ).toHaveBeenCalledTimes(1);
  });

  it('preserves public auction requests', async () => {
    const result = firstValueFrom(
      http.get(AUCTIONS),
    );

    const request =
      controller.expectOne(AUCTIONS);

    expect(
      request.request.headers.has('Authorization'),
    ).toBe(false);

    request.flush([]);

    expect(await result).toEqual([]);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('preserves anonymous player access', async () => {
    status = 'ANONYMOUS';
    lifecycle = null;
    token = null;

    const result = firstValueFrom(
      http.get(PLAYERS),
    );

    const request =
      controller.expectOne(PLAYERS);

    expect(
      request.request.headers.has('Authorization'),
    ).toBe(false);

    request.flush([]);

    expect(await result).toEqual([]);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('preserves explicit bound refresh transport', async () => {
    const url = `${BASE}/refresh`;

    const result = firstValueFrom(
      http.post(url, null, {
        headers: new HttpHeaders({
          Authorization: `Bearer ${TOKEN}`,
        }),
        withCredentials: true,
      }),
    );

    const request = controller.expectOne(url);

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${TOKEN}`);

    expect(
      request.request.withCredentials,
    ).toBe(true);

    request.flush({});

    await result;

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('rejects opted-in external requests', async () => {
    const url =
      'https://external.example.invalid/api/v1/auctions';

    await expect(
      firstValueFrom(
        http.get(url, {
          context: authenticatedRequestContext(),
        }),
      ),
    ).rejects.toMatchObject({
      status: 400,
    });

    controller.expectNone(() => true);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('rejects protected requests without an established session', async () => {
    status = 'ANONYMOUS';
    lifecycle = null;
    token = null;

    await expect(
      firstValueFrom(
        http.get(AUCTIONS, {
          context: authenticatedRequestContext(),
        }),
      ),
    ).rejects.toMatchObject({
      status: 401,
    });

    controller.expectNone(() => true);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('does not replay a protected mutation after rejection', async () => {
    const url = `${AUCTIONS}/fixture/bids`;

    const result = firstValueFrom(
      http.post(url, {
        amount: 5000000,
      }, {
        context: authenticatedRequestContext(),
      }),
    );

    const rejection = expect(result)
      .rejects.toMatchObject({
        status: 401,
      });

    const request = await vi.waitFor(() =>
      controller.expectOne(url),
    );

    expect(request.request.method).toBe('POST');

    expect(request.request.redirect).toBe('error');

    request.flush(
      {},
      {
        status: 401,
        statusText: 'Unauthorized',
      },
    );

    await rejection;

    controller.expectNone(() => true);

    expect(
      session.getValidAccessToken,
    ).toHaveBeenCalledTimes(1);
  });
});
