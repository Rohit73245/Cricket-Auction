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
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { firstValueFrom } from 'rxjs';

import {
  AUTH_API_BASE_URL,
} from '../config/auth-api.config';

import {
  AuthApiService,
  AuthRequestValidationError,
} from './auth-api.service';

import {
  AuthResponseValidationError,
  parseUsernameAvailabilityResponse,
} from '../models/auth-response.validation';

import type {
  UsernameAvailabilityRequest,
} from '../models/auth.models';

const BASE =
  'https://api.example.invalid/api/v1/auth';

const URL =
  `${BASE}/username-availability`;

describe('Username availability response validation', () => {
  it.each([true, false])(
    'accepts boolean availability %s',
    (available) => {
      const input = { available };

      const result =
        parseUsernameAvailabilityResponse(input);

      expect(result).toEqual({ available });
      expect(result).not.toBe(input);
      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it('accepts an exact null-prototype record', () => {
    const input = Object.assign(
      Object.create(null),
      { available: true },
    );

    expect(
      parseUsernameAvailabilityResponse(input),
    ).toEqual({ available: true });
  });

  const invalidResponses: unknown[] = [
    null,
    undefined,
    true,
    false,
    0,
    1,
    '',
    'true',
    [],
    [true],
    {},
    { available: null },
    { available: undefined },
    { available: 0 },
    { available: 1 },
    { available: 'true' },
    { available: 'false' },
    { available: [] },
    { available: {} },
    { available: true, username: 'SyntheticUser' },
    { available: false, email: 'fixture@example.invalid' },
    { available: true, id: 'synthetic-id' },
    { available: true, accessToken: 'synthetic-token' },
    { available: true, [Symbol('extra')]: true },
    Object.create({ available: true }),
    Object.defineProperty({}, 'available', {
      value: true,
      enumerable: false,
    }),
    new (class {
      available = true;
    })(),
  ];

  it.each(
    invalidResponses.map((value, index) => ({
      index,
      value,
    })),
  )(
    'rejects invalid response $index',
    ({ value }) => {
      expect(
        () => parseUsernameAvailabilityResponse(value),
      ).toThrow(AuthResponseValidationError);
    },
  );

  it('rejects accessors without invoking them', () => {
    const getter = vi.fn(() => true);

    const input = Object.defineProperty(
      {},
      'available',
      {
        get: getter,
        enumerable: true,
      },
    );

    expect(
      () => parseUsernameAvailabilityResponse(input),
    ).toThrow(AuthResponseValidationError);

    expect(getter).not.toHaveBeenCalled();
  });
});

describe('Username availability HTTP API', () => {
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
  });

  it.each([true, false])(
    'returns availability %s using the public endpoint',
    async (available) => {
      const pending = firstValueFrom(
        service.checkUsernameAvailability({
          username: 'Synthetic.User',
        }),
      );

      const request = http.expectOne(URL);

      expect(request.request.method).toBe('POST');

      expect(request.request.body).toEqual({
        username: 'Synthetic.User',
      });

      expect(
        request.request.withCredentials,
      ).toBe(false);

      expect(
        request.request.headers.has('Authorization'),
      ).toBe(false);

      request.flush({ available });

      await expect(pending).resolves.toEqual({
        available,
      });
    },
  );

  it.each([
    'abc',
    'sss',
    'Rohit123',
    'sports_fan',
    'Synthetic.User',
    'user-name',
    'a'.repeat(20),
  ])(
    'accepts valid username %s',
    async (username) => {
      const pending = firstValueFrom(
        service.checkUsernameAvailability({
          username,
        }),
      );

      const request = http.expectOne(URL);

      expect(request.request.body).toEqual({
        username,
      });

      request.flush({ available: true });

      await expect(pending).resolves.toEqual({
        available: true,
      });
    },
  );

  const invalidUsernames: unknown[] = [
    '',
    'a',
    'ab',
    'a'.repeat(21),
    ' abc',
    'abc ',
    'ab c',
    'abc\n',
    'abc\r',
    'abc\t',
    'abc\u0000',
    'abc\u200b',
    'abc\u2028',
    'abc\u2029',
    'abc@def',
    'abc/def',
    'abc\\def',
    'abc+def',
    'abc%20',
    'abc😀',
    'éabc',
    null,
    undefined,
    123,
    true,
    {},
    [],
  ];

  it.each(
    invalidUsernames.map((value, index) => ({
      index,
      value,
    })),
  )(
    'rejects invalid username $index before HTTP',
    ({ value }) => {
      expect(
        () => service.checkUsernameAvailability({
          username: value,
        } as UsernameAvailabilityRequest),
      ).toThrow(AuthRequestValidationError);

      http.expectNone(URL);
    },
  );

  it('rejects a missing request before HTTP', () => {
    expect(
      () => service.checkUsernameAvailability(
        undefined as unknown as UsernameAvailabilityRequest,
      ),
    ).toThrow(AuthRequestValidationError);

    http.expectNone(URL);
  });

  it('does not forward additional request fields', async () => {
    const input = {
      username: 'SyntheticUser',
      email: 'fixture@example.invalid',
      password: 'synthetic-password',
    };

    const pending = firstValueFrom(
      service.checkUsernameAvailability(input),
    );

    const request = http.expectOne(URL);

    expect(request.request.body).toEqual({
      username: 'SyntheticUser',
    });

    request.flush({ available: true });

    await expect(pending).resolves.toEqual({
      available: true,
    });
  });

  it.each([
    {},
    { available: 'true' },
    { available: true, email: 'fixture@example.invalid' },
  ])(
    'rejects malformed successful HTTP responses',
    async (response) => {
      const pending = firstValueFrom(
        service.checkUsernameAvailability({
          username: 'SyntheticUser',
        }),
      );

      const assertion = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(URL).flush(response);

      await assertion;

      http.expectNone(URL);
    },
  );

  it.each([
    [400, 'Bad Request'],
    [403, 'Forbidden'],
    [429, 'Too Many Requests'],
    [503, 'Service Unavailable'],
  ] as const)(
    'rejects HTTP %s without automatic retry',
    async (status, statusText) => {
      const pending = firstValueFrom(
        service.checkUsernameAvailability({
          username: 'SyntheticUser',
        }),
      );

      const assertion = expect(pending).rejects
        .toMatchObject({ status });

      http.expectOne(URL).flush(
        { message: 'Synthetic failure' },
        { status, statusText },
      );

      await assertion;

      http.expectNone(URL);
    },
  );

  it('does not retry network failures', async () => {
    const pending = firstValueFrom(
      service.checkUsernameAvailability({
        username: 'SyntheticUser',
      }),
    );

    const assertion = expect(pending).rejects
      .toBeInstanceOf(HttpErrorResponse);

    http.expectOne(URL).error(
      new ProgressEvent('error'),
    );

    await assertion;

    http.expectNone(URL);
  });
});
