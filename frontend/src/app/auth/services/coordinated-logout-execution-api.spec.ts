import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AUTH_REQUIRED } from '../http/auth-request.context';
import { AuthResponseValidationError } from '../models/auth-response.validation';
import { CoordinatedAuthApiService } from './coordinated-auth-api.service';

const base = 'http://localhost:3000/api/v1/auth/coordinated';

const context = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '7',
};

const operation = {
  ...context,
  operationSlot: 'b'.repeat(64),
};

const refreshSlot = 'c'.repeat(64);
const signedIdentity = 'synthetic.header.signature';

const operationId = '18000000-0000-4000-8000-000000000002';

const wrongId = '18000000-0000-4000-8000-000000000003';

const committed = {
  operationId,
  outcome: 'LOGOUT_COMMITTED',
  originalRevision: '7',
  contextRevision: '8',
};

const acknowledged = {
  ...committed,
  outcome: 'LOGOUT_ACKNOWLEDGED',
  acknowledgedAt: '2026-12-19T12:00:00.000Z',
};

interface Contract {
  path: string;
  body: object;
  bearer: boolean;
  response: object;
  invoke: (api: CoordinatedAuthApiService) => Observable<unknown>;
}

const contracts: readonly Contract[] = [
  {
    path: 'logout/execute',
    body: { ...operation, refreshSlot },
    bearer: true,
    response: { operationId, contextRevision: '8' },
    invoke: (api) => api.executeLogout(operation, refreshSlot, signedIdentity, operationId),
  },
  {
    path: 'logout/status',
    body: operation,
    bearer: false,
    response: committed,
    invoke: (api) => api.logoutStatus(operation, operationId),
  },
  {
    path: 'logout/acknowledge',
    body: operation,
    bearer: false,
    response: acknowledged,
    invoke: (api) => api.acknowledgeLogout(operation, operationId),
  },
  {
    path: 'revocation/reconcile',
    body: context,
    bearer: true,
    response: { contextRevision: '8' },
    invoke: (api) => api.reconcileRevokedSession(context, signedIdentity),
  },
];

describe('Dedicated coordinated logout execution API', () => {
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
    it(`enforces exact ${contract.path} transport`, async () => {
      const pending = firstValueFrom(contract.invoke(api));
      const req = http.expectOne(`${base}/${contract.path}`);

      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(contract.body);
      expect(req.request.withCredentials).toBe(true);
      expect(req.request.credentials).toBe('include');
      expect(req.request.redirect).toBe('error');
      expect(req.request.context.get(AUTH_REQUIRED)).toBe(false);
      expect(req.request.params.keys()).toEqual([]);

      expect(req.request.headers.get('Authorization')).toBe(
        contract.bearer ? `Bearer ${signedIdentity}` : null,
      );

      expect(req.request.headers.get('Content-Type')).toBe('application/json');

      req.flush(contract.response);

      const result = await pending;
      expect(result).toEqual(contract.response);
      expect(Object.isFrozen(result)).toBe(true);
    });

    it(`rejects extra response fields for ${contract.path}`, async () => {
      const pending = firstValueFrom(contract.invoke(api));
      const rejection = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(`${base}/${contract.path}`).flush({
        ...contract.response,
        accessToken: 'unexpected',
      });

      await rejection;
    });

    it.each([401, 403, 409, 429, 503])(
      `preserves uncertainty after ${contract.path} HTTP %i`,
      async (status) => {
        const pending = firstValueFrom(contract.invoke(api));
        const rejection = expect(pending).rejects.toMatchObject({ status });

        http.expectOne(`${base}/${contract.path}`).flush({}, { status, statusText: 'Unconfirmed' });

        await rejection;
        http.expectNone(`${base}/${contract.path}`);
      },
    );
  }

  it('accepts exact pending logout evidence', async () => {
    const pending = firstValueFrom(api.logoutStatus(operation, operationId));

    const response = {
      ...committed,
      outcome: 'PENDING',
      contextRevision: '7',
    };

    http.expectOne(`${base}/logout/status`).flush(response);
    expect(await pending).toEqual(response);
  });

  it.each([
    { ...committed, operationId: wrongId },
    { ...committed, originalRevision: '6' },
    { ...committed, contextRevision: '7' },
    { ...committed, contextRevision: '9' },
    { ...committed, contextRevision: '08' },
    { ...committed, outcome: 'LOGOUT_ACKNOWLEDGED' },
    { ...committed, outcome: 'PENDING' },
    { ...committed, outcome: 'RECOVERED' },
    null,
  ])('rejects contradictory logout status %#', async (response) => {
    const pending = firstValueFrom(api.logoutStatus(operation, operationId));

    const rejection = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(`${base}/logout/status`).flush(response);
    await rejection;
  });

  it.each([
    { ...acknowledged, operationId: wrongId },
    { ...acknowledged, originalRevision: '8' },
    { ...acknowledged, contextRevision: '9' },
    { ...acknowledged, outcome: 'LOGOUT_COMMITTED' },
    { ...acknowledged, acknowledgedAt: 'invalid' },
    null,
  ])('rejects malformed acknowledgement %#', async (response) => {
    const pending = firstValueFrom(api.acknowledgeLogout(operation, operationId));

    const rejection = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(`${base}/logout/acknowledge`).flush(response);
    await rejection;
  });

  it.each([
    { operationId: wrongId, contextRevision: '8' },
    { operationId, contextRevision: '7' },
    { operationId, contextRevision: '9' },
    { operationId, contextRevision: '9223372036854775808' },
    null,
  ])('rejects invalid execution receipt %#', async (response) => {
    const pending = firstValueFrom(
      api.executeLogout(operation, refreshSlot, signedIdentity, operationId),
    );

    const rejection = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(`${base}/logout/execute`).flush(response);
    await rejection;
  });

  it.each(['0', '-1', '08', '9223372036854775808', 8])(
    'rejects invalid reconciliation revision %#',
    async (contextRevision) => {
      const pending = firstValueFrom(api.reconcileRevokedSession(context, signedIdentity));

      const rejection = expect(pending).rejects.toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(`${base}/revocation/reconcile`).flush({
        contextRevision,
      });

      await rejection;
    },
  );

  it.each(['', 'invalid', 'Bearer synthetic.header.signature', 'synthetic.header.signature\n'])(
    'rejects malformed signed identity %#',
    (token) => {
      expect(() => api.executeLogout(operation, refreshSlot, token, operationId)).toThrow();

      expect(() => api.reconcileRevokedSession(context, token)).toThrow();
    },
  );

  it('rejects substituted refresh slots', () => {
    for (const slot of [context.contextSlot, operation.operationSlot]) {
      expect(() => api.executeLogout(operation, slot, signedIdentity, operationId)).toThrow();
    }
  });

  it('rejects an unconfirmed context before transport', () => {
    const invalid = { ...operation, contextRevision: '0' };

    expect(() => api.logoutStatus(invalid, operationId)).toThrow();

    expect(() => api.acknowledgeLogout(invalid, operationId)).toThrow();

    expect(() => api.executeLogout(invalid, refreshSlot, signedIdentity, operationId)).toThrow();

    expect(() =>
      api.reconcileRevokedSession({ ...context, contextRevision: '0' }, signedIdentity),
    ).toThrow();
  });
});
