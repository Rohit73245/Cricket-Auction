import {
  provideHttpClient,
} from '@angular/common/http';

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

import {
  AUTH_API_BASE_URL,
} from '../config/auth-api.config';

import {
  AUTH_REQUIRED,
} from '../http/auth-request.context';

import {
  CoordinatedAuthApiService,
} from './coordinated-auth-api.service';

const base = 'http://localhost:3000/api/v1/auth';

const context = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '7',
};

const refreshSlot = 'b'.repeat(64);

const evidence = 'synthetic.header.signature';

const userId = '10000000-0000-4000-8000-000000000001';

const sessionId = '20000000-0000-4000-8000-000000000002';

const revoked = {
  status: 'REVOKED_RECONCILIATION_REQUIRED',
  userId,
  sessionId,
  contextRevision: '7',
};

describe('restricted expired-session transport', () => {
  let api: CoordinatedAuthApiService;

  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AUTH_API_BASE_URL,
          useValue: base,
        },
      ],
    });

    api = TestBed.inject(CoordinatedAuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  function inspect() {
    return firstValueFrom(
      api.inspectExpiredSession(
        context,
        refreshSlot,
        evidence,
        userId,
        sessionId,
      ),
    );
  }

  it('sends only exact restricted inspection credentials', async () => {
    const pending = inspect();

    const request = http.expectOne(
      `${base}/coordinated/session/inspect-expired`,
    );

    expect(request.request.method).toBe('POST');

    expect(request.request.body).toEqual({
      ...context,
      refreshSlot,
    });

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${evidence}`);

    expect(request.request.withCredentials).toBe(true);

    expect(
      request.request.context.get(AUTH_REQUIRED),
    ).toBe(false);

    request.flush(revoked);

    await expect(pending).resolves.toEqual(revoked);
  });

  it('sends restricted reconciliation to its dedicated endpoint', async () => {
    const pending = firstValueFrom(
      api.reconcileExpiredRevokedSession(
        context,
        refreshSlot,
        evidence,
      ),
    );

    const request = http.expectOne(
      `${base}/coordinated/revocation/reconcile-expired`,
    );

    expect(request.request.method).toBe('POST');

    expect(request.request.body).toEqual({
      ...context,
      refreshSlot,
    });

    expect(
      request.request.headers.get('Authorization'),
    ).toBe(`Bearer ${evidence}`);

    expect(request.request.withCredentials).toBe(true);

    expect(
      request.request.context.get(AUTH_REQUIRED),
    ).toBe(false);

    request.flush({ contextRevision: '8' });

    await expect(pending).resolves.toEqual({
      contextRevision: '8',
    });
  });

  it.each(['ACTIVE', 'REVOKED'])(
    'rejects restricted response status %s',
    async (status) => {
      const pending = inspect();

      const assertion = expect(pending).rejects.toThrow();

      http.expectOne(
        `${base}/coordinated/session/inspect-expired`,
      ).flush({ ...revoked, status });

      await assertion;
    },
  );

  it('rejects a response belonging to a different session', async () => {
    const pending = inspect();

    const assertion = expect(pending).rejects.toThrow();

    http.expectOne(
      `${base}/coordinated/session/inspect-expired`,
    ).flush({
      ...revoked,
      sessionId: userId,
    });

    await assertion;
  });

  it('rejects an invalid refresh slot before HTTP', () => {
    expect(() =>
      api.inspectExpiredSession(
        context,
        'invalid',
        evidence,
        userId,
        sessionId,
      ),
    ).toThrow();

    http.expectNone(
      `${base}/coordinated/session/inspect-expired`,
    );
  });

  it('rejects refresh and context slot aliasing', () => {
    expect(() =>
      api.reconcileExpiredRevokedSession(
        context,
        context.contextSlot,
        evidence,
      ),
    ).toThrow();

    http.expectNone(
      `${base}/coordinated/revocation/reconcile-expired`,
    );
  });

  it('rejects revision zero before HTTP', () => {
    expect(() =>
      api.inspectExpiredSession(
        { ...context, contextRevision: '0' },
        refreshSlot,
        evidence,
        userId,
        sessionId,
      ),
    ).toThrow();

    http.expectNone(
      `${base}/coordinated/session/inspect-expired`,
    );
  });

  it('rejects a malformed reconciliation response', async () => {
    const pending = firstValueFrom(
      api.reconcileExpiredRevokedSession(
        context,
        refreshSlot,
        evidence,
      ),
    );

    const assertion = expect(pending).rejects.toThrow();

    http.expectOne(
      `${base}/coordinated/revocation/reconcile-expired`,
    ).flush({ contextRevision: 'invalid' });

    await assertion;
  });
});
