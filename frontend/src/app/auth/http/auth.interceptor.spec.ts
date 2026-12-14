import {
  SessionValidationRestrictionService,
} from '../services/session-validation-restriction.service';

import {
  HttpClient,
  HttpErrorResponse,
  HttpHeaders,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';

import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';

import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';

import {
  AUTH_API_BASE_URL,
} from '../config/auth-api.config';

import {
  AuthSessionService,
} from '../services/auth-session.service';

import {
  AuthStateService,
} from '../state/auth-state.service';

import {
  authenticatedRequestContext,
} from './auth-request.context';

import {
  authInterceptor,
} from './auth.interceptor';

describe('Authentication interceptor security', () => {
  const ORIGIN = 'https://api.example.invalid';

  const BASE = `${ORIGIN}/api/v1/auth`;

  const AUCTIONS = `${ORIGIN}/api/v1/auctions`;

  const PLAYERS = `${ORIGIN}/api/v1/players`;

  const TOKEN = 'fixture.header.signature';

  const NEW_TOKEN = 'refreshed.header.signature';

  let http: HttpClient;

  let controller: HttpTestingController;

  let lifecycle: number | null;

  let currentToken: string | null;

  let currentStatus:
    | 'AUTHENTICATED'
    | 'ANONYMOUS'
    | 'RESTORING'
    | 'UNINITIALIZED';

  const session = {
    getValidAccessToken:
      vi.fn<() => Promise<string | null>>(),

    isExclusiveOperationPending:
      vi.fn<() => boolean>(),
  };

  function configure(base = BASE): void {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(
          withInterceptors([authInterceptor]),
        ),

        provideHttpClientTesting(),

        {
          provide: AUTH_API_BASE_URL,
          useValue: base,
        },

        {
          provide: AuthSessionService,
          useValue: session,
        },

        {
          provide: AuthStateService,
          useValue: {
            status: () => currentStatus,

            getSessionLifecycleId:
              () => lifecycle,

            getAccessToken:
              () => currentToken,
          },
        },
      ],
    });

    http = TestBed.inject(HttpClient);

    controller = TestBed.inject(
      HttpTestingController,
    );
  }

  function protectedGet(
    url = AUCTIONS,
  ): Promise<unknown> {
    return firstValueFrom(
      http.get(url, {
        context: authenticatedRequestContext(),
      }),
    );
  }

  async function expectProtectedRequest(
    url = AUCTIONS,
  ) {
    await vi.waitFor(() => {
      expect(
        session.getValidAccessToken,
      ).toHaveBeenCalled();
    });

    await vi.waitFor(() => {
      controller.expectNone(
        (request) =>
          request.url === url &&
          !request.headers.has('Authorization'),
      );
    });

    return vi.waitFor(() =>
      controller.expectOne(url),
    );
  }

  beforeEach(() => {
    lifecycle = 1;

    currentStatus = 'AUTHENTICATED';

    currentToken = TOKEN;

    session.getValidAccessToken.mockReset();

    session.getValidAccessToken
      .mockResolvedValue(TOKEN);

    session.isExclusiveOperationPending
      .mockReset();

    session.isExclusiveOperationPending
      .mockReturnValue(false);
  });

  afterEach(() => {
    controller?.verify();
  });

  describe('session validation restriction enforcement', () => {
    function restrictLifecycle(target = lifecycle) {
      return vi.spyOn(
        TestBed.inject(SessionValidationRestrictionService),
        'isRestricted',
      ).mockImplementation(value => value === target);
    }

    it('rejects a restricted protected request before token retrieval', async () => {
      configure();
      restrictLifecycle();

      await expect(protectedGet()).rejects.toMatchObject({
        status: 401,
      });

      controller.expectNone(() => true);
      expect(session.getValidAccessToken).not.toHaveBeenCalled();
    });

    it('rejects a restricted protected mutation', async () => {
      configure();
      restrictLifecycle();

      const result = firstValueFrom(
        http.post(AUCTIONS, { amount: 5000000 }, {
          context: authenticatedRequestContext(),
        }),
      );

      await expect(result).rejects.toMatchObject({
        status: 401,
      });

      controller.expectNone(() => true);
      expect(session.getValidAccessToken).not.toHaveBeenCalled();
    });

    it('rejects a request restricted during asynchronous token retrieval', async () => {
      configure();

      let resolve!: (token: string | null) => void;

      session.getValidAccessToken.mockImplementation(
        () => new Promise(done => { resolve = done; }),
      );

      const result = protectedGet();

      const rejection = expect(result).rejects.toMatchObject({
        status: 401,
      });

      await vi.waitFor(() => {
        expect(session.getValidAccessToken)
          .toHaveBeenCalledTimes(1);
      });

      restrictLifecycle();

      resolve(TOKEN);

      await rejection;
      controller.expectNone(() => true);
    });

    it('preserves public access during a restriction', async () => {
      configure();
      restrictLifecycle();

      const result = firstValueFrom(http.get(AUCTIONS));

      const request = controller.expectOne(AUCTIONS);

      expect(request.request.headers.has('Authorization'))
        .toBe(false);

      request.flush([]);

      expect(await result).toEqual([]);
      expect(session.getValidAccessToken).not.toHaveBeenCalled();
    });

    it('preserves explicit account validation transport', async () => {
      configure();
      restrictLifecycle();

      const url = `${BASE}/me`;

      const result = firstValueFrom(http.get(url, {
        headers: new HttpHeaders({
          Authorization: `Bearer ${TOKEN}`,
        }),
        withCredentials: false,
        credentials: 'omit',
        redirect: 'error',
      }));

      const request = controller.expectOne(url);

      expect(request.request.headers.get('Authorization'))
        .toBe(`Bearer ${TOKEN}`);

      expect(request.request.withCredentials).toBe(false);
      expect(request.request.credentials).toBe('omit');
      expect(request.request.redirect).toBe('error');

      request.flush({});

      await result;

      expect(session.getValidAccessToken).not.toHaveBeenCalled();
    });

    it('allows a newer lifecycle despite an older restriction', async () => {
      configure();
      restrictLifecycle(1);

      lifecycle = 2;

      const result = protectedGet();

      const request = await expectProtectedRequest();

      expect(request.request.headers.get('Authorization'))
        .toBe(`Bearer ${TOKEN}`);

      request.flush({ success: true });

      expect(await result).toEqual({ success: true });
    });
  });

  it('passes public auction requests unchanged', async () => {
    configure();

    const result = firstValueFrom(
      http.get(AUCTIONS),
    );

    const request =
      controller.expectOne(AUCTIONS);

    expect(
      request.request.headers.has('Authorization'),
    ).toBe(false);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();

    request.flush({ success: true });

    expect(await result).toEqual({
      success: true,
    });
  });

  it('preserves public guest access', async () => {
    configure();

    lifecycle = null;
    currentToken = null;
    currentStatus = 'ANONYMOUS';

    const result = firstValueFrom(
      http.get(PLAYERS),
    );

    controller.expectOne(PLAYERS)
      .flush([]);

    expect(await result).toEqual([]);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('does not attach tokens to public external requests', async () => {
    configure();

    const url =
      'https://external.example.invalid/resource';

    const result = firstValueFrom(
      http.get(url),
    );

    const request = controller.expectOne(url);

    expect(
      request.request.headers.has('Authorization'),
    ).toBe(false);

    request.flush({});

    await result;

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('preserves explicit authentication transport headers', async () => {
    configure();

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

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();

    request.flush({});

    await result;
  });

  it('attaches the current token to a protected request', async () => {
    configure();

    const result = protectedGet();

    const request =
      await expectProtectedRequest();

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${TOKEN}`);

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

  it('rejects redirects for protected requests', async () => {
    configure();

    const result = protectedGet();

    const request =
      await expectProtectedRequest();

    expect(request.request.redirect).toBe('error');

    request.flush({});

    await result;
  });

  for (const redirect of ['follow', 'manual'] as const) {
    it(`overrides protected redirect mode ${redirect}`, async () => {
      configure();

      const result = firstValueFrom(
        http.get(AUCTIONS, {
          context: authenticatedRequestContext(),
          redirect,
        }),
      );

      const request =
        await expectProtectedRequest();

      expect(request.request.redirect).toBe('error');

      request.flush({});

      await result;
    });
  }

  it('preserves public request redirect behavior', async () => {
    configure();

    const result = firstValueFrom(
      http.get(AUCTIONS, {
        redirect: 'follow',
      }),
    );

    const request =
      controller.expectOne(AUCTIONS);

    expect(request.request.redirect).toBe('follow');

    expect(
      request.request.headers.has('Authorization'),
    ).toBe(false);

    request.flush({});

    await result;
  });

  it('preserves authentication transport redirect configuration', async () => {
    configure();

    const url = `${BASE}/refresh`;

    const result = firstValueFrom(
      http.post(url, null, {
        redirect: 'manual',
        withCredentials: true,
        headers: new HttpHeaders({
          Authorization: `Bearer ${TOKEN}`,
        }),
      }),
    );

    const request =
      controller.expectOne(url);

    expect(request.request.redirect).toBe('manual');

    expect(request.request.withCredentials).toBe(true);

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${TOKEN}`);

    request.flush({});

    await result;

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('supports protected player requests', async () => {
    configure();

    const result = protectedGet(PLAYERS);

    const request =
      await expectProtectedRequest(PLAYERS);

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${TOKEN}`);

    request.flush([]);

    expect(await result).toEqual([]);
  });

  it('preserves request method, body and unrelated headers', async () => {
    configure();

    const url = `${AUCTIONS}/fixture/bids`;

    const body = {
      teamId: 'fixture-team',
      amount: 5000000,
    };

    const result = firstValueFrom(
      http.post(url, body, {
        context: authenticatedRequestContext(),
        headers: new HttpHeaders({
          'X-Test': 'fixture',
        }),
      }),
    );

    const request =
      await expectProtectedRequest(url);

    expect(request.request.method).toBe('POST');

    expect(request.request.body).toEqual(body);

    expect(
      request.request.headers.get('X-Test'),
    ).toBe('fixture');

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${TOKEN}`);

    request.flush({});

    await result;
  });

  const unsafeDestinations = [
    'https://external.example.invalid/api/v1/auctions',
    'http://api.example.invalid/api/v1/auctions',
    'https://api.example.invalid:444/api/v1/auctions',
    '/api/v1/auctions',
    `${BASE}/refresh`,
    `${BASE}/logout`,
    `${BASE}/me`,
    `${BASE}/login`,
    `${AUCTIONS}-fake`,
    `${AUCTIONS}/../auth/refresh`,
    `${AUCTIONS}/%2Fauth`,
    `${AUCTIONS}#fragment`,
  ];

  for (
    const [index, url]
    of unsafeDestinations.entries()
  ) {
    it(`rejects unsafe protected destination ${index + 1}`, async () => {
      configure();

      await expect(
        protectedGet(url),
      ).rejects.toMatchObject({
        status: 400,
      });

      controller.expectNone(() => true);

      expect(
        session.getValidAccessToken,
      ).not.toHaveBeenCalled();
    });
  }

  it('rejects invalid backend configuration', async () => {
    configure('/api/v1/auth');

    await expect(
      protectedGet(),
    ).rejects.toMatchObject({
      status: 400,
    });

    controller.expectNone(() => true);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('rejects an existing authorization header on protected requests', async () => {
    configure();

    const result = firstValueFrom(
      http.get(AUCTIONS, {
        context: authenticatedRequestContext(),

        headers: new HttpHeaders({
          Authorization: 'Bearer other.token.value',
        }),
      }),
    );

    await expect(result).rejects.toMatchObject({
      status: 400,
    });

    controller.expectNone(() => true);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  const unauthenticatedStates = [
    'ANONYMOUS',
    'RESTORING',
    'UNINITIALIZED',
  ] as const;

  for (const status of unauthenticatedStates) {
    it(`rejects protected requests while ${status}`, async () => {
      configure();

      currentStatus = status;
      currentToken = null;
      lifecycle = null;

      await expect(
        protectedGet(),
      ).rejects.toMatchObject({
        status: 401,
      });

      controller.expectNone(() => true);

      expect(
        session.getValidAccessToken,
      ).not.toHaveBeenCalled();
    });
  }

  it('rejects an authenticated state without a lifecycle', async () => {
    configure();

    lifecycle = null;

    await expect(
      protectedGet(),
    ).rejects.toMatchObject({
      status: 401,
    });

    controller.expectNone(() => true);
  });

  it('rejects requests during exclusive authentication operations', async () => {
    configure();

    session.isExclusiveOperationPending
      .mockReturnValue(true);

    await expect(
      protectedGet(),
    ).rejects.toMatchObject({
      status: 401,
    });

    controller.expectNone(() => true);

    expect(
      session.getValidAccessToken,
    ).not.toHaveBeenCalled();
  });

  it('accepts a refreshed token within the same lifecycle', async () => {
    configure();

    currentToken = null;

    session.getValidAccessToken
      .mockImplementation(async () => {
        currentToken = NEW_TOKEN;
        return NEW_TOKEN;
      });

    const result = protectedGet();

    const request =
      await expectProtectedRequest();

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${NEW_TOKEN}`);

    request.flush({});

    await result;
  });

  const invalidTokens: Array<string | null> = [
    null,
    '',
    'invalid',
    'two.parts',
    'four.token.parts.value',
    'invalid token.header.signature',
    'fixture.header.signature\n',
    `${'a'.repeat(4097)}.header.signature`,
  ];

  for (
    const [index, token]
    of invalidTokens.entries()
  ) {
    it(`rejects unusable access token ${index + 1}`, async () => {
      configure();

      currentToken = token;

      session.getValidAccessToken
        .mockResolvedValue(token);

      await expect(
        protectedGet(),
      ).rejects.toMatchObject({
        status: 401,
      });

      controller.expectNone(() => true);
    });
  }

  it('handles rejected token retrieval safely', async () => {
    configure();

    session.getValidAccessToken
      .mockRejectedValue(
        new Error('Internal authentication failure'),
      );

    await expect(
      protectedGet(),
    ).rejects.toMatchObject({
      status: 401,
      statusText: 'Authentication required',
    });

    controller.expectNone(() => true);
  });

  it('rejects a token that no longer matches current state', async () => {
    configure();

    currentToken = NEW_TOKEN;

    await expect(
      protectedGet(),
    ).rejects.toMatchObject({
      status: 401,
    });

    controller.expectNone(() => true);
  });

  const sessionChanges = [
    'LOGOUT',
    'NEW_LIFECYCLE',
    'EXCLUSIVE_OPERATION',
    'TOKEN_CHANGED',
  ] as const;

  for (const change of sessionChanges) {
    it(`rejects pending request after ${change}`, async () => {
      configure();

      let resolve!: (
        token: string | null,
      ) => void;

      session.getValidAccessToken
        .mockImplementation(
          () => new Promise((done) => {
            resolve = done;
          }),
        );

      const result = protectedGet();

      const rejection = expect(result)
        .rejects.toMatchObject({
          status: 401,
        });

      await vi.waitFor(() => {
        expect(
          session.getValidAccessToken,
        ).toHaveBeenCalledTimes(1);
      });

      switch (change) {
        case 'LOGOUT':
          lifecycle = null;
          currentToken = null;
          currentStatus = 'ANONYMOUS';
          break;

        case 'NEW_LIFECYCLE':
          lifecycle = 2;
          break;

        case 'EXCLUSIVE_OPERATION':
          session.isExclusiveOperationPending
            .mockReturnValue(true);
          break;

        case 'TOKEN_CHANGED':
          currentToken = NEW_TOKEN;
          break;
      }

      resolve(TOKEN);

      await rejection;

      controller.expectNone(() => true);
    });
  }

  it('does not dispatch a cancelled pending request', async () => {
    configure();

    let resolve!: (
      token: string | null,
    ) => void;

    session.getValidAccessToken
      .mockImplementation(
        () => new Promise((done) => {
          resolve = done;
        }),
      );

    const next = vi.fn();

    const error = vi.fn();

    const subscription = http.get(AUCTIONS, {
      context: authenticatedRequestContext(),
    }).subscribe({
      next,
      error,
    });

    await vi.waitFor(() => {
      expect(
        session.getValidAccessToken,
      ).toHaveBeenCalledTimes(1);
    });

    subscription.unsubscribe();

    resolve(TOKEN);

    await new Promise<void>((done) => {
      setTimeout(done, 0);
    });

    controller.expectNone(() => true);

    expect(next).not.toHaveBeenCalled();

    expect(error).not.toHaveBeenCalled();
  });

  const serverErrors = [
    400,
    401,
    403,
    409,
    429,
    500,
    503,
  ];

  for (const status of serverErrors) {
    it(`does not replay a mutation after HTTP ${status}`, async () => {
      configure();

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
          status,
        });

      const request =
        await expectProtectedRequest(url);

      request.flush(
        { message: 'Fixture failure' },
        {
          status,
          statusText: 'Fixture error',
        },
      );

      await rejection;

      controller.expectNone(() => true);

      expect(
        session.getValidAccessToken,
      ).toHaveBeenCalledTimes(1);
    });
  }

  it('does not replay a mutation after a network failure', async () => {
    configure();

    const url = `${AUCTIONS}/fixture/bids`;

    const result = firstValueFrom(
      http.post(url, {
        amount: 5000000,
      }, {
        context: authenticatedRequestContext(),
      }),
    );

    const rejection = expect(result)
      .rejects.toBeInstanceOf(HttpErrorResponse);

    const request =
      await expectProtectedRequest(url);

    request.error(
      new ProgressEvent('error'),
    );

    await rejection;

    controller.expectNone(() => true);

    expect(
      session.getValidAccessToken,
    ).toHaveBeenCalledTimes(1);
  });
});
