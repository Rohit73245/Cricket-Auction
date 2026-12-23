import { TestBed } from '@angular/core/testing';
import {
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { firstValueFrom } from 'rxjs';

import {
  AUTH_API_BASE_URL,
} from '../config/auth-api.config';

import {
  AUTH_REQUIRED,
} from '../http/auth-request.context';

import {
  CoordinatedAuthApiService,
  parseSessionInspectionResponse,
} from './coordinated-auth-api.service';

const userId =
  '11111111-1111-4111-8111-111111111111';

const sessionId =
  '22222222-2222-4222-8222-222222222222';

const otherId =
  '33333333-3333-4333-8333-333333333333';

const context = Object.freeze({
  contextSlot: 'a'.repeat(64),
  contextRevision: '7',
});

const evidence = 'aaa.bbb.ccc';

const active = Object.freeze({
  status: 'ACTIVE',
  userId,
  sessionId,
  contextRevision: '7',
});

const endpoint =
  'http://localhost:3000/api/v1/auth/coordinated/session/inspect';

function parse(value: unknown) {
  return parseSessionInspectionResponse(
    value,
    userId,
    sessionId,
    '7',
  );
}

describe('Session inspection response validation', () => {
  it('accepts exact active evidence', () => {
    expect(parse(active)).toEqual(active);
    expect(Object.isFrozen(parse(active))).toBe(true);
  });

  it('accepts exact revoked evidence', () => {
    const revoked = {
      ...active,
      status: 'REVOKED',
    };

    expect(parse(revoked)).toEqual(revoked);
  });

  it('accepts exact revoked retained-authority evidence', () => {
    const retained = {
      ...active,
      status: 'REVOKED_RECONCILIATION_REQUIRED',
    };

    expect(parse(retained)).toEqual(retained);
    expect(Object.isFrozen(parse(retained))).toBe(true);
  });

  it.each([
    { userId: otherId },
    { sessionId: otherId },
    { contextRevision: '6' },
    { contextRevision: '8' },
    { contextRevision: '07' },
    { contextRevision: 7 },
    { refreshToken: 'unexpected' },
    { accessToken: 'unexpected' },
    { contextSlot: 'unexpected' },
  ])('rejects non-exact retained-authority evidence %#', change => {
    expect(() => parse({
      ...active,
      status: 'REVOKED_RECONCILIATION_REQUIRED',
      ...change,
    })).toThrow();
  });

  it.each([
    null,
    undefined,
    [],
    'ACTIVE',
    {},
    { ...active, status: 'UNKNOWN' },
    { ...active, status: 'active' },
    { ...active, userId: otherId },
    { ...active, sessionId: otherId },
    { ...active, contextRevision: '6' },
    { ...active, contextRevision: '8' },
    { ...active, contextRevision: 7 },
    { ...active, contextRevision: '07' },
    { ...active, accessToken: 'unexpected' },
    { ...active, refreshToken: 'unexpected' },
    { ...active, contextSlot: 'unexpected' },
  ])('rejects non-exact response %#', value => {
    expect(() => parse(value)).toThrow();
  });

  it('rejects accessor properties', () => {
    const value = {
      ...active,
      get status() {
        return 'ACTIVE';
      },
    };

    expect(() => parse(value)).toThrow();
  });

  it('rejects symbol properties', () => {
    expect(() =>
      parse({
        ...active,
        [Symbol('extra')]: true,
      }),
    ).toThrow();
  });
});

describe('Coordinated session inspection transport', () => {
  let api: CoordinatedAuthApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AUTH_API_BASE_URL,
          useValue:
            'http://localhost:3000/api/v1/auth',
        },
      ],
    });

    api = TestBed.inject(CoordinatedAuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  function inspect() {
    return firstValueFrom(
      api.inspectSession(
        context,
        evidence,
        userId,
        sessionId,
      ),
    );
  }

  it('sends exact read-only inspection request', async () => {
    const result = inspect();

    const request = http.expectOne(endpoint);

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(context);
    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${evidence}`);

    expect(
      request.request.headers.get('Content-Type'),
    ).toBe('application/json');

    expect(request.request.withCredentials).toBe(true);
    expect(request.request.credentials).toBe('include');
    expect(request.request.redirect).toBe('error');

    expect(
      request.request.context.get(AUTH_REQUIRED),
    ).toBe(false);

    request.flush(active);

    await expect(result).resolves.toEqual(active);
  });

  it('returns exact revoked evidence', async () => {
    const result = inspect();

    const revoked = {
      ...active,
      status: 'REVOKED',
    };

    http.expectOne(endpoint).flush(revoked);

    await expect(result).resolves.toEqual(revoked);
  });

  it('returns exact revoked retained-authority evidence', async () => {
    const result = inspect();

    const retained = {
      ...active,
      status: 'REVOKED_RECONCILIATION_REQUIRED',
    };

    http.expectOne(endpoint).flush(retained);

    await expect(result).resolves.toEqual(retained);
    http.expectNone(() => true);
  });

  it('rejects retained-authority evidence for another session', async () => {
    const result = inspect();
    const rejected = expect(result).rejects.toThrow();

    http.expectOne(endpoint).flush({
      ...active,
      status: 'REVOKED_RECONCILIATION_REQUIRED',
      sessionId: otherId,
    });

    await rejected;
    http.expectNone(() => true);
  });

  it('rejects mismatched authoritative identity', async () => {
    const result = inspect();
    const rejected = expect(result).rejects.toThrow();

    http.expectOne(endpoint).flush({
      ...active,
      sessionId: otherId,
    });

    await rejected;
  });

  it.each([400, 401, 409, 429, 503])(
    'does not retry or fall back after HTTP %i',
    async status => {
      const result = inspect();

      const rejected = expect(result).rejects.toMatchObject({
        status,
      });

      http.expectOne(endpoint).flush(
        {},
        {
          status,
          statusText: 'Inspection unavailable',
        },
      );

      await rejected;

      http.expectNone(() => true);
    },
  );

  it('rejects invalid request evidence before HTTP', () => {
    expect(() =>
      api.inspectSession(
        context,
        'invalid',
        userId,
        sessionId,
      ),
    ).toThrow();

    expect(() =>
      api.inspectSession(
        {
          ...context,
          contextRevision: '0',
        },
        evidence,
        userId,
        sessionId,
      ),
    ).toThrow();

    expect(() =>
      api.inspectSession(
        context,
        evidence,
        'invalid-user',
        sessionId,
      ),
    ).toThrow();

    expect(() =>
      api.inspectSession(
        context,
        evidence,
        userId,
        'invalid-session',
      ),
    ).toThrow();

    http.expectNone(() => true);
  });
});
