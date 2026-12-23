import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AUTH_REQUIRED } from '../http/auth-request.context';
import { AuthResponseValidationError } from '../models/auth-response.validation';
import { CoordinatedAuthApiService } from './coordinated-auth-api.service';

const base = 'http://localhost:3000/api/v1/auth/coordinated/logout';

const context = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '7',
};

const requestId = '18000000-0000-4000-8000-000000000001';

const operationId = '18000000-0000-4000-8000-000000000002';

const operation = {
  ...context,
  operationSlot: 'b'.repeat(64),
};

const expiresAt = '2026-12-20T00:00:00.000Z';

const prepared = {
  requestId,
  operationId,
  kind: 'SESSION_LOGOUT',
  operationSlot: operation.operationSlot,
  expiresAt,
};

interface Contract {
  path: string;
  body: object;
  response: object;
  invoke: (api: CoordinatedAuthApiService) => Observable<unknown>;
}

const contracts: readonly Contract[] = [
  {
    path: 'prepare',
    body: { ...context, requestId },
    response: prepared,
    invoke: (api) => api.prepareLogout(context, requestId),
  },
  {
    path: 'confirm',
    body: operation,
    response: { operationId, confirmed: true },
    invoke: (api) => api.confirmLogout(operation, operationId),
  },
  {
    path: 'preparation-status',
    body: { ...context, requestId },
    response: {
      requestId,
      outcome: 'ABANDONABLE',
      operationId,
      expiresAt,
    },
    invoke: (api) => api.logoutPreparationStatus(context, requestId),
  },
  {
    path: 'cancel-preparation',
    body: { ...context, requestId },
    response: { requestId, cancelled: true },
    invoke: (api) => api.cancelLogoutPreparation(context, requestId),
  },
];

describe('Dedicated durable logout preparation API', () => {
  let api: CoordinatedAuthApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });

    api = TestBed.inject(CoordinatedAuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  for (const contract of contracts) {
    it(`enforces the exact ${contract.path} transport`, async () => {
      const pending = firstValueFrom(contract.invoke(api));
      const req = http.expectOne(`${base}/${contract.path}`);

      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(contract.body);
      expect(req.request.withCredentials).toBe(true);
      expect(req.request.credentials).toBe('include');
      expect(req.request.redirect).toBe('error');
      expect(req.request.context.get(AUTH_REQUIRED)).toBe(false);
      expect(req.request.headers.has('Authorization')).toBe(false);
      expect(req.request.headers.get('Content-Type')).toBe('application/json');
      expect(req.request.params.keys()).toEqual([]);

      req.flush(contract.response);

      const result = await pending;
      expect(result).toEqual(contract.response);
      expect(Object.isFrozen(result)).toBe(true);
    });

    it(`rejects extra fields from ${contract.path}`, async () => {
      const pending = firstValueFrom(contract.invoke(api));
      const rejected = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(`${base}/${contract.path}`).flush({
        ...contract.response,
        unexpected: true,
      });

      await rejected;
    });

    it.each([401, 409, 503])(`does not retry ${contract.path} after HTTP %i`, async (status) => {
      const pending = firstValueFrom(contract.invoke(api));
      const rejected = expect(pending).rejects.toMatchObject({ status });

      http.expectOne(`${base}/${contract.path}`).flush({}, { status, statusText: 'Unconfirmed' });

      await rejected;
      http.expectNone(`${base}/${contract.path}`);
    });
  }

  it.each([
    { ...prepared, kind: 'EMAIL_LOGIN' },
    { ...prepared, requestId: operationId },
    { ...prepared, operationId: requestId },
    { ...prepared, operationId: 'invalid' },
    { ...prepared, operationSlot: context.contextSlot },
    { ...prepared, operationSlot: 'invalid' },
    { ...prepared, expiresAt: 'invalid' },
    { ...prepared, recoveryCredential: 'unexpected' },
    null,
  ])('rejects malformed logout preparation %#', async (value) => {
    const pending = firstValueFrom(api.prepareLogout(context, requestId));

    const rejected = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(`${base}/prepare`).flush(value);
    await rejected;
  });

  it.each([
    { operationId: requestId, confirmed: true },
    { operationId, confirmed: false },
    { operationId, confirmed: true, unexpected: true },
  ])('rejects invalid confirmation %#', async (value) => {
    const pending = firstValueFrom(api.confirmLogout(operation, operationId));

    const rejected = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(`${base}/confirm`).flush(value);
    await rejected;
  });

  it.each(['NOT_RECORDED', 'CANCELLED'])(
    'accepts exact preparation outcome %s',
    async (outcome) => {
      const pending = firstValueFrom(api.logoutPreparationStatus(context, requestId));

      http.expectOne(`${base}/preparation-status`).flush({
        requestId,
        outcome,
      });

      expect(await pending).toEqual({ requestId, outcome });
    },
  );

  it('rejects a substituted preparation operation', async () => {
    const pending = firstValueFrom(api.logoutPreparationStatus(context, requestId));

    const rejected = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(`${base}/preparation-status`).flush({
      requestId,
      outcome: 'ABANDONABLE',
      operationId: requestId,
      expiresAt,
    });

    await rejected;
  });

  it('rejects unconfirmed cancellation', async () => {
    const pending = firstValueFrom(api.cancelLogoutPreparation(context, requestId));

    const rejected = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(`${base}/cancel-preparation`).flush({
      requestId,
      cancelled: false,
    });

    await rejected;
  });

  it.each(['0', '07', '-1', '9223372036854775808'])(
    'rejects an invalid context revision %s',
    (contextRevision) => {
      expect(() => api.prepareLogout({ ...context, contextRevision }, requestId)).toThrow();

      http.expectNone(`${base}/prepare`);
    },
  );

  it('rejects invalid request identifiers before transport', () => {
    expect(() => api.prepareLogout(context, 'invalid')).toThrow();

    expect(() => api.confirmLogout(operation, 'invalid')).toThrow();

    expect(() => api.logoutPreparationStatus(context, 'invalid')).toThrow();

    expect(() => api.cancelLogoutPreparation(context, 'invalid')).toThrow();
  });

  it('keeps logout outside generic operation endpoints', () => {
    expect(() =>
      api.prepareDurableOperation(context, 'SESSION_LOGOUT' as never, requestId),
    ).toThrow();

    expect(() => api.confirmOperation(operation, 'SESSION_LOGOUT' as never)).toThrow();

    expect(() => api.status(operation, 'SESSION_LOGOUT' as never)).toThrow();
  });
});
