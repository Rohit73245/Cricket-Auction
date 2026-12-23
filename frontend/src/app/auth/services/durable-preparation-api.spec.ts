import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { AUTH_REQUIRED } from '../http/auth-request.context';
import {
  CoordinatedAuthApiService,
} from './coordinated-auth-api.service';

const context = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '1',
};

const requestId = '18000000-0000-4000-8000-000000000001';

const response = {
  requestId,
  operationId: '18000000-0000-4000-8000-000000000002',
  kind: 'EMAIL_LOGIN',
  operationSlot: 'b'.repeat(64),
  expiresAt: '2026-12-16T00:00:00.000Z',
};

const url =
  'http://localhost:3000/api/v1/auth/coordinated/operation/preparation-prepare';

describe('durable preparation HTTP transport', () => {
  let api: CoordinatedAuthApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });

    api = TestBed.inject(CoordinatedAuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ] as const)('uses the exact protected transport for %s', async kind => {
    const pending = firstValueFrom(
      api.prepareDurableOperation(context, kind, requestId),
    );

    const req = http.expectOne(url);

    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      ...context,
      kind,
      requestId,
    });

    expect(req.request.withCredentials).toBe(true);
    expect(req.request.credentials).toBe('include');
    expect(req.request.redirect).toBe('error');
    expect(req.request.context.get(AUTH_REQUIRED)).toBe(false);
    expect(req.request.headers.has('Authorization')).toBe(false);

    expect(req.request.headers.get('Content-Type'))
      .toBe('application/json');

    req.flush({ ...response, kind });

    expect(await pending).toEqual({ ...response, kind });
  });

  it.each([
    { ...response, requestId: response.operationId },
    { ...response, kind: 'GOOGLE_LOGIN' },
    { ...response, operationSlot: context.contextSlot },
    { ...response, recoveryCredential: 'unexpected' },
    { ...response, expiresAt: 'invalid' },
    null,
  ])('rejects invalid server response %#', async value => {
    const pending = firstValueFrom(
      api.prepareDurableOperation(
        context, 'EMAIL_LOGIN', requestId,
      ),
    );

    const rejected = expect(pending).rejects.toBeDefined();

    http.expectOne(url).flush(value);

    await rejected;
    http.expectNone(url);
  });

  it.each([
    '',
    'invalid',
    requestId + ' ',
    requestId.toUpperCase().replace('18000000', 'A8000000'),
  ])('rejects invalid request identifier %#', value => {
    expect(() => api.prepareDurableOperation(
      context, 'EMAIL_LOGIN', value,
    )).toThrow();

    http.expectNone(url);
  });

  it('rejects an unconfirmed browser context', () => {
    expect(() => api.prepareDurableOperation(
      { ...context, contextRevision: '0' },
      'EMAIL_LOGIN',
      requestId,
    )).toThrow();

    http.expectNone(url);
  });

  it('rejects unsupported preparation kinds', () => {
    expect(() => api.prepareDurableOperation(
      context,
      'GOOGLE_ENROLLMENT' as never,
      requestId,
    )).toThrow();

    http.expectNone(url);
  });

  it('does not retry an uncertain server response', async () => {
    const pending = firstValueFrom(
      api.prepareDurableOperation(
        context, 'EMAIL_LOGIN', requestId,
      ),
    );

    const rejected = expect(pending).rejects.toBeDefined();

    http.expectOne(url).flush(
      {},
      { status: 409, statusText: 'Conflict' },
    );

    await rejected;
    http.expectNone(url);
  });
});
