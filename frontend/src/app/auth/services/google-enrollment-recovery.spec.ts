import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  provideHttpClientTesting,
  HttpTestingController,
} from '@angular/common/http/testing';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { firstValueFrom } from 'rxjs';
import { AuthApiService } from './auth-api.service';
import type {
  OwnAccountResponse,
} from '../models/auth.models';
import {
  AuthResponseValidationError,
  parseGoogleEnrollmentResponse,
  takeEnrollmentRecoveryCredential,
} from '../models/auth-response.validation';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const ACCOUNT: OwnAccountResponse = {
  id: USER_ID,
  fullName: 'Fixture User',
  username: 'fixture_user',
  email: 'fixture@example.invalid',
  emailVerified: false,
  createdAt: '2026-12-11T12:00:00.000Z',
  updatedAt: '2026-12-11T12:00:00.000Z',
};

const CREDENTIALS = {
  userId: USER_ID,
  accessToken: 'fixture.header.signature',
  tokenType: 'Bearer',
  expiresIn: 900,
};

const VALID = {
  ...CREDENTIALS,
  tokenType: 'Bearer' as const,
  status: 'AUTHENTICATED' as const,
  account: ACCOUNT,
};

const WRONG_ID = '22222222-2222-4222-8222-222222222222';

function captureError(value: unknown): unknown {
  try {
    parseGoogleEnrollmentResponse(value);
  } catch (error) {
    return error;
  }

  throw new Error('Expected response rejection');
}

describe('Google enrollment recovery credentials', () => {
  it('accepts a completely valid response', () => {
    expect(parseGoogleEnrollmentResponse(VALID))
      .toEqual(VALID);
  });

  it('rejects inconsistent identity and permits cleanup once', () => {
    expect(WRONG_ID).not.toBe(USER_ID);

    const error = captureError({
      ...VALID,
      account: { ...ACCOUNT, id: WRONG_ID },
    });

    expect(error)
      .toBeInstanceOf(AuthResponseValidationError);

    expect(takeEnrollmentRecoveryCredential(error))
      .toBe(CREDENTIALS.accessToken);

    expect(takeEnrollmentRecoveryCredential(error))
      .toBeNull();
  });

  it.each([
    null,
    {},
    { ...ACCOUNT, fullName: null },
    { ...ACCOUNT, unexpected: true },
  ])('recovers only validated credentials for invalid account %#',
    account => {
      const error = captureError({
        ...VALID,
        account,
      });

      expect(takeEnrollmentRecoveryCredential(error))
        .toBe(CREDENTIALS.accessToken);

      expect(takeEnrollmentRecoveryCredential(error))
        .toBeNull();
    },
  );

  it.each([
    '',
    'invalid-token',
    'a.b',
    'a.b.c.d',
    'a.b.c\n',
    'a.b.c\r',
    ' a.b.c',
    'a.b.c ',
    'a'.repeat(4097),
    null,
  ])('never recovers malformed access token %#',
    accessToken => {
      const error = captureError({
        ...VALID,
        accessToken,
        account: null,
      });

      expect(takeEnrollmentRecoveryCredential(error))
        .toBeNull();
    },
  );

  it.each([
    { userId: 'invalid-id' },
    { tokenType: 'Basic' },
    { expiresIn: -1 },
    { status: 'UNKNOWN' },
    { unexpected: true },
  ])('rejects invalid credential envelopes %#',
    changes => {
      const error = captureError({
        ...VALID,
        ...changes,
        account: null,
      });

      expect(takeEnrollmentRecoveryCredential(error))
        .toBeNull();
    },
  );

  it('does not expose credentials through error properties', () => {
    const error = captureError({
      ...VALID,
      account: null,
    }) as Error;

    expect(String(error))
      .not.toContain(CREDENTIALS.accessToken);

    expect(JSON.stringify(error))
      .not.toContain(CREDENTIALS.accessToken);

    for (const key of Reflect.ownKeys(error)) {
      const descriptor =
        Object.getOwnPropertyDescriptor(error, key);

      expect(String(descriptor?.value))
        .not.toContain(CREDENTIALS.accessToken);
    }

    expect(takeEnrollmentRecoveryCredential(error))
      .toBe(CREDENTIALS.accessToken);
  });

  it('does not recover credentials from fabricated errors', () => {
    expect(takeEnrollmentRecoveryCredential(
      new AuthResponseValidationError(),
    )).toBeNull();

    expect(takeEnrollmentRecoveryCredential({
      accessToken: CREDENTIALS.accessToken,
    })).toBeNull();

    expect(takeEnrollmentRecoveryCredential(null))
      .toBeNull();
  });

  it('keeps recovery credentials isolated by exception identity', () => {
    const first = captureError({
      ...VALID,
      account: null,
    });

    const second = captureError({
      ...VALID,
      accessToken: 'second.header.signature',
      account: null,
    });

    expect(takeEnrollmentRecoveryCredential(second))
      .toBe('second.header.signature');

    expect(takeEnrollmentRecoveryCredential(first))
      .toBe(CREDENTIALS.accessToken);

    expect(takeEnrollmentRecoveryCredential(first))
      .toBeNull();

    expect(takeEnrollmentRecoveryCredential(second))
      .toBeNull();
  });
});

describe('Google enrollment HTTP recovery transport', () => {
  let api: AuthApiService;
  let http: HttpTestingController;

  const request = {
    token: 'A'.repeat(43),
    username: ACCOUNT.username,
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });

    api = TestBed.inject(AuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  it('preserves the private recovery exception through HTTP parsing',
    async () => {
      const pending = firstValueFrom(
        api.googleEnrollment(request),
      ).then(
        () => null,
        error => error,
      );

      const call = http.expectOne(req =>
        req.url.endsWith('/google/enrollment'),
      );

      expect(call.request.method).toBe('POST');
      expect(call.request.withCredentials).toBe(true);
      expect(call.request.body).toEqual(request);

      call.flush({
        ...VALID,
        account: { ...ACCOUNT, id: WRONG_ID },
      });

      const error = await pending;

      expect(error)
        .toBeInstanceOf(AuthResponseValidationError);

      expect(takeEnrollmentRecoveryCredential(error))
        .toBe(CREDENTIALS.accessToken);

      expect(takeEnrollmentRecoveryCredential(error))
        .toBeNull();
    },
  );

  it('does not recover a malformed HTTP credential',
    async () => {
      const pending = firstValueFrom(
        api.googleEnrollment(request),
      ).then(
        () => null,
        error => error,
      );

      http.expectOne(req =>
        req.url.endsWith('/google/enrollment'),
      ).flush({
        ...VALID,
        accessToken: 'invalid-token',
        account: null,
      });

      const error = await pending;

      expect(error)
        .toBeInstanceOf(AuthResponseValidationError);

      expect(takeEnrollmentRecoveryCredential(error))
        .toBeNull();
    },
  );

  it('does not recover credentials from HTTP error bodies',
    async () => {
      const pending = firstValueFrom(
        api.googleEnrollment(request),
      ).then(
        () => null,
        error => error,
      );

      http.expectOne(req =>
        req.url.endsWith('/google/enrollment'),
      ).flush(
        { ...VALID, account: null },
        {
          status: 503,
          statusText: 'Service Unavailable',
        },
      );

      const error = await pending;

      expect(error.status).toBe(503);

      expect(takeEnrollmentRecoveryCredential(error))
        .toBeNull();
    },
  );

  it('preserves the normal successful HTTP response',
    async () => {
      const pending = firstValueFrom(
        api.googleEnrollment(request),
      );

      http.expectOne(req =>
        req.url.endsWith('/google/enrollment'),
      ).flush(VALID);

      expect(await pending).toEqual(VALID);
    },
  );
});
