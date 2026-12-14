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
  type Observable,
} from 'rxjs';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  AUTH_API_BASE_URL,
  AuthApiConfigurationError,
} from '../config/auth-api.config';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

import {
  AuthApiService,
  AuthRequestValidationError,
} from './auth-api.service';

const BASE =
  'https://api.example.invalid/api/v1/auth';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const ACCESS_TOKEN =
  'fixture.header.signature';

const PASSWORD =
  '  Synthetic Password 123!  ';

const TIMESTAMP =
  '2026-12-11T12:00:00.000Z';

const ACCOUNT = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: true,
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
};

const CREDENTIALS = {
  userId: USER_ID,
  accessToken: ACCESS_TOKEN,
  tokenType: 'Bearer' as const,
  expiresIn: 900,
};

const REGISTER_REQUEST = {
  fullName: ACCOUNT.fullName,
  username: ACCOUNT.username,
  email: ACCOUNT.email,
  password: PASSWORD,
  confirmPassword: PASSWORD,
};

const LOGIN_REQUEST = {
  identifier: ACCOUNT.username,
  password: PASSWORD,
};

const VERIFY_REQUEST = {
  token: 'synthetic-verification-token',
};

const EMAIL_REQUEST = {
  email: ACCOUNT.email,
};

const RESET_REQUEST = {
  token: 'synthetic-reset-token',
  password: PASSWORD,
  confirmPassword: PASSWORD,
};

const GOOGLE_LOGIN_REQUEST = {
  credential: 'synthetic-google-credential',
  nonce: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA',
};

const GOOGLE_ENROLLMENT_REQUEST = {
  token: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA',
  fullName: ACCOUNT.fullName,
  username: ACCOUNT.username,
};

const GOOGLE_AUTHENTICATED = {
  status: 'AUTHENTICATED' as const,
  ...CREDENTIALS,
};

const GOOGLE_REGISTRATION_REQUIRED = {
  status: 'REGISTRATION_REQUIRED' as const,
  token: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA',
  expiresAt: TIMESTAMP,
  fullName: ACCOUNT.fullName,
};

const GOOGLE_ENROLLED = {
  ...GOOGLE_AUTHENTICATED,
  account: ACCOUNT,
};

interface ContractCase {
  readonly name: string;
  readonly path: string;
  readonly method: 'GET' | 'POST';
  readonly body: object | null;
  readonly withCredentials: boolean;
  readonly authorization: boolean;
  readonly status: number;
  readonly response: object | null;
  readonly expected: unknown;
  readonly invoke: (
    service: AuthApiService,
  ) => Observable<unknown>;
}

const CONTRACTS: readonly ContractCase[] = [
  {
    name: 'register',
    path: 'register',
    method: 'POST',
    body: REGISTER_REQUEST,
    withCredentials: false,
    authorization: false,
    status: 201,
    response: ACCOUNT,
    expected: ACCOUNT,
    invoke: (service) =>
      service.register(REGISTER_REQUEST),
  },
  {
    name: 'login',
    path: 'login',
    method: 'POST',
    body: LOGIN_REQUEST,
    withCredentials: true,
    authorization: false,
    status: 200,
    response: CREDENTIALS,
    expected: CREDENTIALS,
    invoke: (service) =>
      service.login(LOGIN_REQUEST),
  },
  {
    name: 'refresh',
    path: 'refresh',
    method: 'POST',
    body: null,
    withCredentials: true,
    authorization: false,
    status: 200,
    response: CREDENTIALS,
    expected: CREDENTIALS,
    invoke: (service) =>
      service.refresh(),
  },
  {
    name: 'logout',
    path: 'logout',
    method: 'POST',
    body: null,
    withCredentials: true,
    authorization: true,
    status: 204,
    response: null,
    expected: undefined,
    invoke: (service) =>
      service.logout(ACCESS_TOKEN),
  },
  {
    name: 'me',
    path: 'me',
    method: 'GET',
    body: null,
    withCredentials: false,
    authorization: true,
    status: 200,
    response: ACCOUNT,
    expected: ACCOUNT,
    invoke: (service) =>
      service.me(ACCESS_TOKEN),
  },
  {
    name: 'verify email',
    path: 'verify-email',
    method: 'POST',
    body: VERIFY_REQUEST,
    withCredentials: false,
    authorization: false,
    status: 200,
    response: { verified: true },
    expected: { verified: true },
    invoke: (service) =>
      service.verifyEmail(VERIFY_REQUEST),
  },
  {
    name: 'resend verification',
    path: 'resend-verification',
    method: 'POST',
    body: EMAIL_REQUEST,
    withCredentials: false,
    authorization: false,
    status: 200,
    response: { message: 'Synthetic response.' },
    expected: { message: 'Synthetic response.' },
    invoke: (service) =>
      service.resendVerification(EMAIL_REQUEST),
  },
  {
    name: 'forgot password',
    path: 'forgot-password',
    method: 'POST',
    body: EMAIL_REQUEST,
    withCredentials: false,
    authorization: false,
    status: 200,
    response: { message: 'Synthetic response.' },
    expected: { message: 'Synthetic response.' },
    invoke: (service) =>
      service.forgotPassword(EMAIL_REQUEST),
  },
  {
    name: 'reset password',
    path: 'reset-password',
    method: 'POST',
    body: RESET_REQUEST,
    withCredentials: false,
    authorization: false,
    status: 200,
    response: { reset: true },
    expected: { reset: true },
    invoke: (service) =>
      service.resetPassword(RESET_REQUEST),
  },
  {
    name: 'Google challenge',
    path: 'google/challenge',
    method: 'POST',
    body: {},
    withCredentials: true,
    authorization: false,
    status: 200,
    response: {
      nonce: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA',
      expiresAt: TIMESTAMP,
    },
    expected: {
      nonce: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA',
      expiresAt: TIMESTAMP,
    },
    invoke: (service) =>
      service.googleChallenge(),
  },
  {
    name: 'Google login authenticated',
    path: 'google/login',
    method: 'POST',
    body: GOOGLE_LOGIN_REQUEST,
    withCredentials: true,
    authorization: false,
    status: 200,
    response: GOOGLE_AUTHENTICATED,
    expected: GOOGLE_AUTHENTICATED,
    invoke: (service) =>
      service.googleLogin(GOOGLE_LOGIN_REQUEST),
  },
  {
    name: 'Google login registration required',
    path: 'google/login',
    method: 'POST',
    body: GOOGLE_LOGIN_REQUEST,
    withCredentials: true,
    authorization: false,
    status: 200,
    response: GOOGLE_REGISTRATION_REQUIRED,
    expected: GOOGLE_REGISTRATION_REQUIRED,
    invoke: (service) =>
      service.googleLogin(GOOGLE_LOGIN_REQUEST),
  },
  {
    name: 'Google enrollment',
    path: 'google/enrollment',
    method: 'POST',
    body: GOOGLE_ENROLLMENT_REQUEST,
    withCredentials: true,
    authorization: false,
    status: 201,
    response: GOOGLE_ENROLLED,
    expected: GOOGLE_ENROLLED,
    invoke: (service) =>
      service.googleEnrollment(
        GOOGLE_ENROLLMENT_REQUEST,
      ),
  },
];

describe('AuthApiService HTTP contracts', () => {
  let service: AuthApiService;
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

    service = TestBed.inject(AuthApiService);

    http = TestBed.inject(
      HttpTestingController,
    );
  });

  afterEach(() => {
    http.verify();
  });

  it('creates the authentication API service', () => {
    expect(service).toBeTruthy();
  });

  it('covers all twelve authentication endpoints', () => {
    expect(
      new Set(
        CONTRACTS.map((item) => item.path),
      ).size,
    ).toBe(12);
  });

  for (const contract of CONTRACTS) {
    describe(contract.name, () => {
      it('uses the exact HTTP method and URL', async () => {
        const result = firstValueFrom(
          contract.invoke(service),
        );

        const request = http.expectOne(
          `${BASE}/${contract.path}`,
        );

        expect(request.request.method).toBe(
          contract.method,
        );

        expect(request.request.urlWithParams).toBe(
          `${BASE}/${contract.path}`,
        );

        expect(
          request.request.params.keys(),
        ).toEqual([]);

        request.flush(contract.response, {
          status: contract.status,
          statusText: 'Success',
        });

        await expect(result).resolves.toEqual(
          contract.expected,
        );
      });

      it('sends the exact request body', async () => {
        const result = firstValueFrom(
          contract.invoke(service),
        );

        const request = http.expectOne(
          `${BASE}/${contract.path}`,
        );

        expect(request.request.body).toEqual(
          contract.body,
        );

        request.flush(contract.response, {
          status: contract.status,
          statusText: 'Success',
        });

        await result;
      });

      it('uses the correct credential policy', async () => {
        const result = firstValueFrom(
          contract.invoke(service),
        );

        const request = http.expectOne(
          `${BASE}/${contract.path}`,
        );

        expect(
          request.request.withCredentials,
        ).toBe(contract.withCredentials);

        expect(
          request.request.headers.get(
            'Authorization',
          ),
        ).toBe(
          contract.authorization
            ? `Bearer ${ACCESS_TOKEN}`
            : null,
        );

        expect(
          request.request.headers.has('Cookie'),
        ).toBe(false);

        expect(
          request.request.headers.has('Origin'),
        ).toBe(false);

        request.flush(contract.response, {
          status: contract.status,
          statusText: 'Success',
        });

        await result;
      });

      it('rejects malformed successful responses', async () => {
        const result = firstValueFrom(
          contract.invoke(service),
        );

        const assertion = expect(
          result,
        ).rejects.toBeInstanceOf(
          AuthResponseValidationError,
        );

        const request = http.expectOne(
          `${BASE}/${contract.path}`,
        );

        request.flush(
          { unexpected: 'synthetic-value' },
          {
            status: 200,
            statusText: 'OK',
          },
        );

        await assertion;

        http.expectNone(
          `${BASE}/${contract.path}`,
        );
      });

      it('propagates HTTP failures without retrying', async () => {
        const result = firstValueFrom(
          contract.invoke(service),
        );

        const assertion = expect(
          result,
        ).rejects.toMatchObject({
          status: 429,
        });

        const request = http.expectOne(
          `${BASE}/${contract.path}`,
        );

        request.flush(
          { message: 'Synthetic rate limit.' },
          {
            status: 429,
            statusText: 'Too Many Requests',
            headers: {
              'Retry-After': '60',
            },
          },
        );

        await assertion;

        http.expectNone(
          `${BASE}/${contract.path}`,
        );
      });

      it('propagates network failures without retrying', async () => {
        const result = firstValueFrom(
          contract.invoke(service),
        );

        const assertion = expect(
          result,
        ).rejects.toMatchObject({
          status: 0,
        });

        const request = http.expectOne(
          `${BASE}/${contract.path}`,
        );

        request.error(
          new ProgressEvent('error'),
        );

        await assertion;

        http.expectNone(
          `${BASE}/${contract.path}`,
        );
      });
    });
  }

  describe('request field isolation', () => {
    it('does not forward additional registration fields', async () => {
      const input = {
        ...REGISTER_REQUEST,
        role: 'synthetic-admin',
        emailVerified: true,
        unexpected: 'synthetic-value',
      };

      const result = firstValueFrom(
        service.register(input),
      );

      const request = http.expectOne(
        `${BASE}/register`,
      );

      expect(request.request.body).toEqual(
        REGISTER_REQUEST,
      );

      request.flush(ACCOUNT);

      await result;
    });

    it('does not forward additional login fields', async () => {
      const input = {
        ...LOGIN_REQUEST,
        accessToken: ACCESS_TOKEN,
        rememberMe: true,
      };

      const result = firstValueFrom(
        service.login(input),
      );

      const request = http.expectOne(
        `${BASE}/login`,
      );

      expect(request.request.body).toEqual(
        LOGIN_REQUEST,
      );

      request.flush(CREDENTIALS);

      await result;
    });

    it('does not forward additional Google enrollment fields', async () => {
      const input = {
        ...GOOGLE_ENROLLMENT_REQUEST,
        email: ACCOUNT.email,
        role: 'synthetic-admin',
      };

      const result = firstValueFrom(
        service.googleEnrollment(input),
      );

      const request = http.expectOne(
        `${BASE}/google/enrollment`,
      );

      expect(request.request.body).toEqual(
        GOOGLE_ENROLLMENT_REQUEST,
      );

      request.flush(GOOGLE_ENROLLED);

      await result;
    });

    it('does not forward additional password reset fields', async () => {
      const input = {
        ...RESET_REQUEST,
        userId: USER_ID,
        email: ACCOUNT.email,
      };

      const result = firstValueFrom(
        service.resetPassword(input),
      );

      const request = http.expectOne(
        `${BASE}/reset-password`,
      );

      expect(request.request.body).toEqual(
        RESET_REQUEST,
      );

      request.flush({ reset: true });

      await result;
    });

    it('preserves exact password whitespace', async () => {
      const result = firstValueFrom(
        service.login(LOGIN_REQUEST),
      );

      const request = http.expectOne(
        `${BASE}/login`,
      );

      expect(
        request.request.body.password,
      ).toBe(PASSWORD);

      request.flush(CREDENTIALS);

      await result;
    });
  });

  describe('explicit Bearer token validation', () => {
    const invalidTokens = [
      '',
      ' ',
      'fixture',
      'fixture.header',
      'fixture.header.signature.extra',
      '.header.signature',
      'fixture..signature',
      'fixture.header.',
      `Bearer ${ACCESS_TOKEN}`,
      `${ACCESS_TOKEN} `,
      `${ACCESS_TOKEN}\r\nInjected: value`,
      'fixture.header.signature=',
      null,
      undefined,
      123,
      {},
    ];

    for (const method of ['me', 'logout'] as const) {
      it.each(invalidTokens)(
        `${method} rejects malformed token %s`,
        (token) => {
          expect(
            () => service[method](
              token as string,
            ),
          ).toThrow(AuthRequestValidationError);

          http.expectNone(() => true);
        },
      );
    }

    it('does not disclose malformed token contents', () => {
      const marker =
        'synthetic-private-token-marker';

      let caught: unknown;

      try {
        service.me(marker);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(
        AuthRequestValidationError,
      );

      expect(String(caught)).not.toContain(
        marker,
      );

      http.expectNone(() => true);
    });
  });

  describe('HTTP error propagation', () => {
    it.each([
      400,
      401,
      403,
      409,
      429,
      500,
      503,
    ])('preserves HTTP status %s', async (status) => {
      const result = firstValueFrom(
        service.login(LOGIN_REQUEST),
      );

      const assertion = expect(
        result,
      ).rejects.toMatchObject({
        status,
      });

      const request = http.expectOne(
        `${BASE}/login`,
      );

      request.flush(
        { message: 'Synthetic error.' },
        {
          status,
          statusText: 'Failure',
        },
      );

      await assertion;

      http.expectNone(`${BASE}/login`);
    });

    it('preserves Retry-After for later error handling', async () => {
      const result = firstValueFrom(
        service.refresh(),
      );

      const captured = result.catch(
        (error: unknown) => error,
      );

      const request = http.expectOne(
        `${BASE}/refresh`,
      );

      request.flush(
        { message: 'Synthetic rate limit.' },
        {
          status: 429,
          statusText: 'Too Many Requests',
          headers: {
            'Retry-After': '30',
          },
        },
      );

      const error = await captured;

      expect(error).toBeInstanceOf(
        HttpErrorResponse,
      );

      expect(
        (error as HttpErrorResponse)
          .headers.get('Retry-After'),
      ).toBe('30');
    });
  });

  describe('observable execution', () => {
    it('does not issue requests before subscription', async () => {
      const operation = service.refresh();

      http.expectNone(() => true);

      const result = firstValueFrom(operation);

      const request = http.expectOne(
        `${BASE}/refresh`,
      );

      request.flush(CREDENTIALS);

      await expect(result).resolves.toEqual(
        CREDENTIALS,
      );
    });

    it('does not implicitly refresh after an unauthorized response', async () => {
      const result = firstValueFrom(
        service.me(ACCESS_TOKEN),
      );

      const assertion = expect(
        result,
      ).rejects.toMatchObject({
        status: 401,
      });

      const request = http.expectOne(
        `${BASE}/me`,
      );

      request.flush(
        { message: 'Synthetic unauthorized.' },
        {
          status: 401,
          statusText: 'Unauthorized',
        },
      );

      await assertion;

      http.expectNone(`${BASE}/refresh`);
    });

    it('does not persist credentials in browser storage', async () => {
      const beforeLocal = localStorage.length;
      const beforeSession = sessionStorage.length;

      const result = firstValueFrom(
        service.login(LOGIN_REQUEST),
      );

      const request = http.expectOne(
        `${BASE}/login`,
      );

      request.flush(CREDENTIALS);

      await result;

      expect(localStorage.length).toBe(
        beforeLocal,
      );

      expect(sessionStorage.length).toBe(
        beforeSession,
      );

      for (const storage of [
        localStorage,
        sessionStorage,
      ]) {
        for (
          let index = 0;
          index < storage.length;
          index++
        ) {
          const key = storage.key(index);

          if (key !== null) {
            expect(
              storage.getItem(key),
            ).not.toContain(ACCESS_TOKEN);
          }
        }
      }
    });
  });
});

describe('AuthApiService destination configuration', () => {
  it('uses the local development default', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });

    const service = TestBed.inject(
      AuthApiService,
    );

    const http = TestBed.inject(
      HttpTestingController,
    );

    const result = firstValueFrom(
      service.refresh(),
    );

    const request = http.expectOne(
      'http://localhost:3000/api/v1/auth/refresh',
    );

    request.flush(CREDENTIALS);

    await result;

    http.verify();
  });

  it('normalizes a configured trailing slash', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AUTH_API_BASE_URL,
          useValue: `${BASE}/`,
        },
      ],
    });

    const service = TestBed.inject(
      AuthApiService,
    );

    const http = TestBed.inject(
      HttpTestingController,
    );

    const result = firstValueFrom(
      service.refresh(),
    );

    const request = http.expectOne(
      `${BASE}/refresh`,
    );

    request.flush(CREDENTIALS);

    await result;

    http.verify();
  });

  it('rejects an invalid API destination before sending requests', () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AUTH_API_BASE_URL,
          useValue:
            'http://api.example.invalid/api/v1/auth',
        },
      ],
    });

    expect(
      () => TestBed.inject(AuthApiService),
    ).toThrow(AuthApiConfigurationError);

    const http = TestBed.inject(
      HttpTestingController,
    );

    http.expectNone(() => true);

    http.verify();
  });
});


describe('Google optional full-name HTTP contract', () => {
  let service: AuthApiService;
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

    service = TestBed.inject(AuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  it('omits the full-name property when not supplied', async () => {
    const input = {
      token: GOOGLE_ENROLLMENT_REQUEST.token,
      username: GOOGLE_ENROLLMENT_REQUEST.username,
    };

    const result = firstValueFrom(
      service.googleEnrollment(input),
    );

    const request = http.expectOne(
      `${BASE}/google/enrollment`,
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(input);

    expect(
      Object.hasOwn(request.request.body, 'fullName'),
    ).toBe(false);

    expect(request.request.withCredentials).toBe(true);

    expect(
      request.request.headers.has('Authorization'),
    ).toBe(false);

    request.flush(GOOGLE_ENROLLED);

    await expect(result).resolves.toEqual(
      GOOGLE_ENROLLED,
    );
  });

  it('preserves the supplied fallback name', async () => {
    const input = {
      ...GOOGLE_ENROLLMENT_REQUEST,
      fullName: 'रोहित भोसले',
    };

    const result = firstValueFrom(
      service.googleEnrollment(input),
    );

    const request = http.expectOne(
      `${BASE}/google/enrollment`,
    );

    expect(request.request.body).toEqual(input);

    expect(
      Object.hasOwn(request.request.body, 'fullName'),
    ).toBe(true);

    request.flush(GOOGLE_ENROLLED);

    await expect(result).resolves.toEqual(
      GOOGLE_ENROLLED,
    );
  });

  it('isolates extra fields when the name is omitted', async () => {
    const input = {
      token: GOOGLE_ENROLLMENT_REQUEST.token,
      username: GOOGLE_ENROLLMENT_REQUEST.username,
      email: ACCOUNT.email,
      role: 'synthetic-admin',
      browserBinding: 'synthetic-private-value',
      emailVerified: true,
    };

    const result = firstValueFrom(
      service.googleEnrollment(input),
    );

    const request = http.expectOne(
      `${BASE}/google/enrollment`,
    );

    expect(request.request.body).toEqual({
      token: input.token,
      username: input.username,
    });

    request.flush(GOOGLE_ENROLLED);

    await result;
  });

  it.each([
    ACCOUNT.fullName,
    null,
  ])('accepts registration response name %#', async (fullName) => {
    const result = firstValueFrom(
      service.googleLogin(GOOGLE_LOGIN_REQUEST),
    );

    const request = http.expectOne(
      `${BASE}/google/login`,
    );

    const response = {
      ...GOOGLE_REGISTRATION_REQUIRED,
      fullName,
    };

    request.flush(response);

    await expect(result).resolves.toEqual(response);
  });

  it('rejects the outdated response without full name', async () => {
    const result = firstValueFrom(
      service.googleLogin(GOOGLE_LOGIN_REQUEST),
    );

    const assertion = expect(result).rejects.toBeInstanceOf(
      AuthResponseValidationError,
    );

    const request = http.expectOne(
      `${BASE}/google/login`,
    );

    request.flush({
      status: 'REGISTRATION_REQUIRED',
      token: GOOGLE_REGISTRATION_REQUIRED.token,
      expiresAt: TIMESTAMP,
    });

    await assertion;

    http.expectNone(`${BASE}/google/login`);
  });

  it.each([
    '',
    ' Fixture User ',
    123,
    'A'.repeat(101),
  ])('rejects malformed response name %#', async (fullName) => {
    const result = firstValueFrom(
      service.googleLogin(GOOGLE_LOGIN_REQUEST),
    );

    const assertion = expect(result).rejects.toBeInstanceOf(
      AuthResponseValidationError,
    );

    const request = http.expectOne(
      `${BASE}/google/login`,
    );

    request.flush({
      ...GOOGLE_REGISTRATION_REQUIRED,
      fullName,
    });

    await assertion;

    http.expectNone(`${BASE}/google/login`);
  });

  it('does not persist Google enrollment credentials', async () => {
    const beforeLocal = JSON.stringify(localStorage);
    const beforeSession = JSON.stringify(sessionStorage);

    const result = firstValueFrom(
      service.googleLogin(GOOGLE_LOGIN_REQUEST),
    );

    const request = http.expectOne(
      `${BASE}/google/login`,
    );

    request.flush(GOOGLE_REGISTRATION_REQUIRED);

    await result;

    expect(JSON.stringify(localStorage)).toBe(beforeLocal);
    expect(JSON.stringify(sessionStorage)).toBe(beforeSession);
  });
});


describe('Dedicated session recovery transport', () => {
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


  it('verifies email without session credentials or redirects', async () => {
    const result = firstValueFrom(
      api.verifyEmail(VERIFY_REQUEST),
    );

    const request = http.expectOne(
      `${BASE}/verify-email`,
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(VERIFY_REQUEST);
    expect(request.request.withCredentials).toBe(false);
    expect(request.request.credentials).toBe('omit');
    expect(request.request.redirect).toBe('error');
    expect(request.request.headers.has('Authorization')).toBe(false);

    request.flush({ verified: true });

    await expect(result).resolves.toEqual({
      verified: true,
    });

    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/logout`);
  });

  it('resends verification without session credentials or redirects', async () => {
    const result = firstValueFrom(
      api.resendVerification(EMAIL_REQUEST),
    );

    const request = http.expectOne(
      `${BASE}/resend-verification`,
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(EMAIL_REQUEST);
    expect(request.request.withCredentials).toBe(false);
    expect(request.request.credentials).toBe('omit');
    expect(request.request.redirect).toBe('error');
    expect(request.request.headers.has('Authorization')).toBe(false);

    const response = {
      message: 'If an eligible account exists, a verification email will be sent.',
    };

    request.flush(response);

    await expect(result).resolves.toEqual(response);

    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/logout`);
  });

  it('does not retry an unconfirmed verification request', async () => {
    const result = firstValueFrom(
      api.verifyEmail(VERIFY_REQUEST),
    );

    const assertion = expect(result)
      .rejects.toMatchObject({ status: 0 });

    http.expectOne(`${BASE}/verify-email`)
      .error(new ProgressEvent('error'));

    await assertion;

    http.expectNone(`${BASE}/verify-email`);
    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/logout`);
  });

  it('does not retry an unconfirmed resend request', async () => {
    const result = firstValueFrom(
      api.resendVerification(EMAIL_REQUEST),
    );

    const assertion = expect(result)
      .rejects.toMatchObject({ status: 0 });

    http.expectOne(`${BASE}/resend-verification`)
      .error(new ProgressEvent('error'));

    await assertion;

    http.expectNone(`${BASE}/resend-verification`);
    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/logout`);
  });

  it('requests password recovery without session credentials or redirects', async () => {
    const result = firstValueFrom(
      api.forgotPassword(EMAIL_REQUEST),
    );

    const request = http.expectOne(
      `${BASE}/forgot-password`,
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(EMAIL_REQUEST);
    expect(request.request.withCredentials).toBe(false);
    expect(request.request.credentials).toBe('omit');
    expect(request.request.redirect).toBe('error');
    expect(request.request.headers.has('Authorization')).toBe(false);
    expect(request.request.headers.has('Cookie')).toBe(false);

    const response = {
      message: 'If an eligible account exists, a password reset email will be sent.',
    };

    request.flush(response);

    await expect(result).resolves.toEqual(response);

    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/logout`);
    http.expectNone(`${BASE}/session-recovery`);
  });

  it('resets passwords without session credentials or redirects', async () => {
    const result = firstValueFrom(
      api.resetPassword(RESET_REQUEST),
    );

    const request = http.expectOne(
      `${BASE}/reset-password`,
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(RESET_REQUEST);
    expect(request.request.withCredentials).toBe(false);
    expect(request.request.credentials).toBe('omit');
    expect(request.request.redirect).toBe('error');
    expect(request.request.headers.has('Authorization')).toBe(false);
    expect(request.request.headers.has('Cookie')).toBe(false);

    request.flush({ reset: true });

    await expect(result).resolves.toEqual({ reset: true });

    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/logout`);
    http.expectNone(`${BASE}/session-recovery`);
  });

  it('does not retry an unconfirmed password recovery request', async () => {
    const result = firstValueFrom(
      api.forgotPassword(EMAIL_REQUEST),
    );

    const assertion = expect(result)
      .rejects.toMatchObject({ status: 0 });

    http.expectOne(`${BASE}/forgot-password`)
      .error(new ProgressEvent('error'));

    await assertion;

    http.expectNone(`${BASE}/forgot-password`);
    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/logout`);
  });

  it('does not retry an unconfirmed password reset', async () => {
    const result = firstValueFrom(
      api.resetPassword(RESET_REQUEST),
    );

    const assertion = expect(result)
      .rejects.toMatchObject({ status: 0 });

    http.expectOne(`${BASE}/reset-password`)
      .error(new ProgressEvent('error'));

    await assertion;

    http.expectNone(`${BASE}/reset-password`);
    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/logout`);
  });

  it('sends the supplied credential without cookie credentials', async () => {
    const result = firstValueFrom(
      api.recoverSession(ACCESS_TOKEN),
    );

    const request = http.expectOne(
      `${BASE}/session-recovery`,
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${ACCESS_TOKEN}`);

    expect(request.request.withCredentials).toBe(false);
    expect(request.request.credentials).toBe('omit');
    expect(request.request.redirect).toBe('error');

    request.flush(null, {
      status: 204,
      statusText: 'No Content',
    });

    await expect(result).resolves.toBeUndefined();
  });

  it.each([
    '',
    'invalid',
    'a.b',
    'a.b.c.d',
    'Bearer a.b.c',
    ' a.b.c',
    'a.b.c ',
    'a.b.c\n',
    `${'a'.repeat(4096)}.b.c`,
  ])('rejects invalid credential case %#', (token) => {
    expect(() => api.recoverSession(token))
      .toThrow(AuthRequestValidationError);

    http.expectNone(`${BASE}/session-recovery`);
  });

  it.each([200, 201, 202])(
    'rejects unexpected success status %s',
    async (status) => {
      const result = firstValueFrom(
        api.recoverSession(ACCESS_TOKEN),
      );

      const assertion = expect(result)
        .rejects.toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(`${BASE}/session-recovery`)
        .flush(null, {
          status,
          statusText: 'Unexpected success',
        });

      await assertion;
    },
  );

  it('rejects an unexpected response body', async () => {
    const result = firstValueFrom(
      api.recoverSession(ACCESS_TOKEN),
    );

    const assertion = expect(result)
      .rejects.toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(`${BASE}/session-recovery`)
      .flush({ unexpected: true }, {
        status: 204,
        statusText: 'No Content',
      });

    await assertion;
  });

  it.each([400, 401, 403, 429, 503])(
    'propagates HTTP %s without refreshing or retrying',
    async (status) => {
      const result = firstValueFrom(
        api.recoverSession(ACCESS_TOKEN),
      );

      const assertion = expect(result)
        .rejects.toMatchObject({ status });

      http.expectOne(`${BASE}/session-recovery`)
        .flush(null, {
          status,
          statusText: 'Recovery failed',
        });

      await assertion;

      http.expectNone(`${BASE}/refresh`);
      http.expectNone(`${BASE}/session-recovery`);
      http.expectNone(`${BASE}/logout`);
    },
  );

  it('does not retry a network failure', async () => {
    const result = firstValueFrom(
      api.recoverSession(ACCESS_TOKEN),
    );

    const assertion = expect(result)
      .rejects.toMatchObject({ status: 0 });

    http.expectOne(`${BASE}/session-recovery`)
      .error(new ProgressEvent('error'));

    await assertion;

    http.expectNone(`${BASE}/refresh`);
    http.expectNone(`${BASE}/session-recovery`);
  });
});
