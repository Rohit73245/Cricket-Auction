import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, type Observable } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { AUTH_API_BASE_URL } from '../config/auth-api.config';
import { AUTH_REQUIRED } from '../http/auth-request.context';
import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';
import { AuthRequestValidationError } from './auth-api.service';
import {
  CoordinatedAuthApiService,
} from './coordinated-auth-api.service';

const BASE = 'https://api.example.invalid/api/v1/auth';
const CONTEXT = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '1',
};
const OPERATION = {
  ...CONTEXT,
  operationSlot: 'b'.repeat(64),
};
const SLOT = 'c'.repeat(64);
const SECRET = 'A'.repeat(43);
const JWT = 'fixture.header.signature';
const ID = '11111111-1111-4111-8111-111111111111';
const EXPIRES = '2026-12-16T12:00:00.000Z';

interface Contract {
  path: string;
  body: object;
  invoke: (api: CoordinatedAuthApiService) => Observable<unknown>;
}

const CONTRACTS: readonly Contract[] = [
  {
    path: 'operation/preparation-status',
    body: { ...CONTEXT, kind: 'EMAIL_LOGIN', requestId: ID },
    invoke: api => api.preparationStatus(
      CONTEXT, 'EMAIL_LOGIN', ID,
    ),
  },
  {
    path: 'operation/preparation-cancel',
    body: { ...CONTEXT, kind: 'EMAIL_LOGIN', requestId: ID },
    invoke: api => api.cancelPreparationRequest(
      CONTEXT, 'EMAIL_LOGIN', ID,
    ),
  },
  {
    path: 'operation/abandonment-status',
    body: CONTEXT,
    invoke: api => api.abandonmentStatus(CONTEXT),
  },
  {
    path: 'operation/abandon',
    body: { ...CONTEXT, operationId: ID },
    invoke: api => api.abandonPreparation(CONTEXT, ID),
  },

  {
    path: 'context/prepare',
    body: {},
    invoke: api => api.prepareContext(),
  },
  {
    path: 'context/confirm',
    body: { contextSlot: CONTEXT.contextSlot },
    invoke: api => api.confirmContext(CONTEXT.contextSlot),
  },
  {
    path: 'operation/prepare',
    body: { ...CONTEXT, kind: 'EMAIL_LOGIN' },
    invoke: api => api.prepareOperation(CONTEXT, 'EMAIL_LOGIN'),
  },
  {
    path: 'operation/confirm',
    body: { ...OPERATION, kind: 'EMAIL_LOGIN' },
    invoke: api => api.confirmOperation(OPERATION, 'EMAIL_LOGIN'),
  },
  {
    path: 'operation/finalize-failure',
    body: { ...OPERATION, kind: 'EMAIL_LOGIN' },
    invoke: api => api.finalizeEmailLoginFailure(OPERATION),
  },
  {
    path: 'operation/status',
    body: { ...OPERATION, kind: 'SESSION_REFRESH' },
    invoke: api => api.status(OPERATION, 'SESSION_REFRESH'),
  },
  {
    path: 'login',
    body: {
      ...OPERATION,
      identifier: 'fixture_user',
      password: ' Synthetic Password! ',
    },
    invoke: api => api.login(
      OPERATION, 'fixture_user', ' Synthetic Password! ',
    ),
  },
  {
    path: 'session/refresh',
    body: {
      ...OPERATION,
      refreshSlot: SLOT,
      signedEvidence: JWT,
    },
    invoke: api => api.refresh(OPERATION, SLOT, JWT),
  },
  {
    path: 'session/restore',
    body: { ...OPERATION, refreshSlot: SLOT },
    invoke: api => api.restore(OPERATION, SLOT),
  },
  {
    path: 'session/recover',
    body: { ...OPERATION, kind: 'SESSION_REFRESH' },
    invoke: api => api.recover(OPERATION, 'SESSION_REFRESH'),
  },
  {
    path: 'session/reconcile',
    body: {
      ...OPERATION,
      contextRevision: '2',
      kind: 'EMAIL_LOGIN',
    },
    invoke: api => api.reconcileSession(
      { ...OPERATION, contextRevision: '2' },
      'EMAIL_LOGIN',
    ),
  },
  {
    path: 'session/acknowledge',
    body: { ...OPERATION, kind: 'EMAIL_LOGIN' },
    invoke: api => api.acknowledge(OPERATION, 'EMAIL_LOGIN'),
  },
  {
    path: 'google/challenge/issue',
    body: OPERATION,
    invoke: api => api.issueGoogleChallenge(OPERATION),
  },
  {
    path: 'google/challenge/acknowledge',
    body: { ...OPERATION, challengeSlot: SLOT },
    invoke: api => api.acknowledgeGoogleChallenge(OPERATION, SLOT),
  },
  {
    path: 'google/login',
    body: {
      ...OPERATION,
      challengeSlot: SLOT,
      nonce: SECRET,
      credential: JWT,
    },
    invoke: api => api.googleLogin(OPERATION, SLOT, SECRET, JWT),
  },
  {
    path: 'google/enrollment',
    body: {
      ...OPERATION,
      enrollmentSlot: SLOT,
      token: SECRET,
      username: 'fixture_user',
      fullName: '',
    },
    invoke: api => api.completeGoogleEnrollment(
      OPERATION, SLOT, SECRET, 'fixture_user', null,
    ),
  },
  {
    path: 'google/enrollment/continue',
    body: OPERATION,
    invoke: api => api.continueGoogleEnrollment(OPERATION),
  },
];

describe('CoordinatedAuthApiService', () => {
  let api: CoordinatedAuthApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AUTH_API_BASE_URL, useValue: BASE },
      ],
    });

    api = TestBed.inject(CoordinatedAuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  describe('bound restoration successor recovery', () => {
    const successor = '22222222-2222-4222-8222-222222222222';
    const identity = {
      operationId: ID,
      userId: '33333333-3333-4333-8333-333333333333',
      sessionId: '44444444-4444-4444-8444-444444444444',
    };
    const reference = { ...OPERATION, contextRevision: '3' };
    const url = BASE + '/coordinated/session/recover-restoration';

    const response = {
      operationId: successor,
      userId: identity.userId,
      sessionId: identity.sessionId,
      accessToken: JWT,
      tokenType: 'Bearer',
      expiresIn: 300,
      contextRevision: '3',
      contextExpiresAt: '2027-01-14T00:00:00.000Z',
      sessionCreatedAt: '2026-12-15T00:00:00.000Z',
      sessionExpiresAt: '2027-01-14T00:00:00.000Z',
      refreshCookieSlot: SLOT,
      refreshGeneration: '1',
    };

    const invoke = () => firstValueFrom(
      api.recoverRestorationSuccessor(
        reference, '1', successor, identity,
      ),
    );

    it('accepts exact authenticated successor evidence', async () => {
      const pending = invoke();
      const req = http.expectOne(url);

      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({
        ...reference,
        originalRevision: '1',
        predecessorOperationId: identity.operationId,
        userId: identity.userId,
        sessionId: identity.sessionId,
      });
      expect(req.request.withCredentials).toBe(true);
      expect(req.request.credentials).toBe('include');
      expect(req.request.redirect).toBe('error');
      expect(req.request.context.get(AUTH_REQUIRED)).toBe(false);
      expect(req.request.headers.has('Authorization')).toBe(false);

      req.flush(response);

      const result = await pending;
      expect(result).toEqual(response);
      expect(Object.isFrozen(result)).toBe(true);
    });

    it.each([
      { operationId: ID },
      { userId: ID },
      { sessionId: ID },
      { contextRevision: '4' },
      { refreshGeneration: '0' },
      { refreshGeneration: '2' },
      { refreshCookieSlot: CONTEXT.contextSlot },
      { refreshCookieSlot: OPERATION.operationSlot },
      { contextExpiresAt: '2027-01-15T00:00:00.000Z' },
      { sessionCreatedAt: '2026-12-16T00:00:00.000Z' },
      { accessToken: 'invalid' },
      { tokenType: 'Basic' },
      { expiresIn: 901 },
      { refreshToken: SECRET },
      { unexpected: true },
    ])('rejects inconsistent successor evidence %#', async patch => {
      const pending = invoke();
      const rejected = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush({ ...response, ...patch });
      await rejected;
      http.expectNone(url);
    });

    it.each(['0', '2', '01', '-1', 'invalid'])(
      'rejects invalid original revision %# before HTTP',
      original => {
        expect(() => api.recoverRestorationSuccessor(
          reference, original, successor, identity,
        )).toThrow(AuthRequestValidationError);
        http.expectNone(url);
      },
    );

    it('rejects predecessor substitution before HTTP', () => {
      expect(() => api.recoverRestorationSuccessor(
        reference, '1', ID, identity,
      )).toThrow(AuthRequestValidationError);
      http.expectNone(url);
    });

    it('retains captured identity after caller mutation', async () => {
      const mutable = { ...identity };
      const operation = { ...reference };

      const pending = firstValueFrom(
        api.recoverRestorationSuccessor(
          operation, '1', successor, mutable,
        ),
      );

      const req = http.expectOne(url);
      mutable.userId = ID;
      mutable.sessionId = ID;
      operation.contextRevision = '4';

      req.flush(response);
      expect(await pending).toEqual(response);
    });

    it.each([401, 409, 429, 503])(
      'preserves HTTP error %s without fallback',
      async status => {
        const pending = invoke();
        const rejected = expect(pending).rejects
          .toMatchObject({ status });

        http.expectOne(url).flush({}, {
          status,
          statusText: 'Fixture error',
        });

        await rejected;
        http.expectNone(url);
        http.expectNone(BASE + '/coordinated/session/restore');
        http.expectNone(BASE + '/coordinated/session/refresh');
        http.expectNone(BASE + '/refresh');
      },
    );
  });

  it('accepts a bound preparation status', async () => {
    const pending = firstValueFrom(
      api.preparationStatus(CONTEXT, 'EMAIL_LOGIN', ID),
    );

    http.expectOne(
      BASE + '/coordinated/operation/preparation-status',
    ).flush({ requestId: ID, outcome: 'NOT_RECORDED' });

    expect(await pending).toEqual({
      requestId: ID,
      outcome: 'NOT_RECORDED',
    });
  });

  it('accepts exact durable cancellation confirmation', async () => {
    const pending = firstValueFrom(
      api.cancelPreparationRequest(CONTEXT, 'EMAIL_LOGIN', ID),
    );

    http.expectOne(
      BASE + '/coordinated/operation/preparation-cancel',
    ).flush({ requestId: ID, cancelled: true });

    expect(await pending).toEqual({
      requestId: ID,
      cancelled: true,
    });
  });

  it('rejects malformed preparation identifiers before HTTP', () => {
    expect(() => api.preparationStatus(
      CONTEXT, 'EMAIL_LOGIN', 'invalid',
    )).toThrow(AuthRequestValidationError);

    expect(() => api.cancelPreparationRequest(
      CONTEXT, 'EMAIL_LOGIN', 'invalid',
    )).toThrow(AuthRequestValidationError);

    http.expectNone(
      BASE + '/coordinated/operation/preparation-status',
    );
    http.expectNone(
      BASE + '/coordinated/operation/preparation-cancel',
    );
  });

  it('rejects preparation reconciliation on revision zero', () => {
    const context = { ...CONTEXT, contextRevision: '0' };

    expect(() => api.preparationStatus(
      context, 'EMAIL_LOGIN', ID,
    )).toThrow(AuthRequestValidationError);

    expect(() => api.cancelPreparationRequest(
      context, 'EMAIL_LOGIN', ID,
    )).toThrow(AuthRequestValidationError);
  });

  for (const contract of CONTRACTS) {
    it(`enforces the ${contract.path} HTTP contract`, async () => {
      const pending = firstValueFrom(contract.invoke(api));
      const rejection = expect(pending).rejects.toBeInstanceOf(
        AuthResponseValidationError,
      );

      const req = http.expectOne(
        `${BASE}/coordinated/${contract.path}`,
      );

      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(contract.body);
      expect(req.request.withCredentials).toBe(true);
      expect(req.request.credentials).toBe('include');
      expect(req.request.redirect).toBe('error');
      expect(req.request.context.get(AUTH_REQUIRED)).toBe(false);
      expect(req.request.headers.has('Authorization')).toBe(false);
      expect(req.request.headers.get('Content-Type'))
        .toBe('application/json');
      expect(req.request.params.keys()).toEqual([]);

      req.flush({ unexpected: true });

      await rejection;
    });

    it(`does not retry ${contract.path} after a conflict`, async () => {
      const pending = firstValueFrom(contract.invoke(api));
      const rejection = expect(pending).rejects.toMatchObject({
        status: 409,
      });

      http.expectOne(`${BASE}/coordinated/${contract.path}`)
        .flush({}, { status: 409, statusText: 'Conflict' });

      await rejection;

      http.expectNone(`${BASE}/coordinated/${contract.path}`);
    });
  }

  it('accepts absence of an abandoned preparation', async () => {
    const pending = firstValueFrom(
      api.abandonmentStatus(CONTEXT),
    );

    http.expectOne(
      `${BASE}/coordinated/operation/abandonment-status`,
    ).flush({ outcome: 'NONE' });

    expect(await pending).toEqual({ outcome: 'NONE' });
  });

  it('accepts an eligible preparation reference', async () => {
    const response = {
      outcome: 'ABANDONABLE',
      operationId: ID,
      kind: 'EMAIL_LOGIN',
      expiresAt: EXPIRES,
    };

    const pending = firstValueFrom(
      api.abandonmentStatus(CONTEXT),
    );

    http.expectOne(
      `${BASE}/coordinated/operation/abandonment-status`,
    ).flush(response);

    expect(await pending).toEqual(response);
  });

  it('accepts cancellation of the requested preparation', async () => {
    const pending = firstValueFrom(
      api.abandonPreparation(CONTEXT, ID),
    );

    const response = {
      operationId: ID,
      cancelled: true,
    };

    http.expectOne(
      `${BASE}/coordinated/operation/abandon`,
    ).flush(response);

    expect(await pending).toEqual(response);
  });

  it('rejects cancellation of a substituted operation', async () => {
    const pending = firstValueFrom(
      api.abandonPreparation(CONTEXT, ID),
    );

    const rejection = expect(pending).rejects
      .toBeInstanceOf(AuthResponseValidationError);

    http.expectOne(
      `${BASE}/coordinated/operation/abandon`,
    ).flush({
      operationId: '22222222-2222-4222-8222-222222222222',
      cancelled: true,
    });

    await rejection;
  });

  it.each([
    '',
    'invalid',
    ID + ' ',
    ID + '\\n',
  ])('rejects invalid abandonment identifier %#', value => {
    expect(() => api.abandonPreparation(CONTEXT, value))
      .toThrow(AuthRequestValidationError);

    http.expectNone(
      `${BASE}/coordinated/operation/abandon`,
    );
  });

  it('accepts a valid context response', async () => {
    const response = { ...CONTEXT, expiresAt: EXPIRES };
    const pending = firstValueFrom(api.prepareContext());

    http.expectOne(`${BASE}/coordinated/context/prepare`)
      .flush(response);

    expect(await pending).toEqual(response);
  });

  it('accepts a valid operation response', async () => {
    const response = {
      operationId: ID,
      operationSlot: OPERATION.operationSlot,
      kind: 'EMAIL_LOGIN',
      expiresAt: EXPIRES,
    };

    const pending = firstValueFrom(
      api.prepareOperation(CONTEXT, 'EMAIL_LOGIN'),
    );

    http.expectOne(`${BASE}/coordinated/operation/prepare`)
      .flush(response);

    expect(await pending).toEqual(response);
  });

  it('accepts operation confirmation', async () => {
    const response = { operationId: ID, confirmed: true };
    const pending = firstValueFrom(
      api.confirmOperation(OPERATION, 'EMAIL_LOGIN'),
    );

    http.expectOne(`${BASE}/coordinated/operation/confirm`)
      .flush(response);

    expect(await pending).toEqual(response);
  });

  it('accepts a valid reconciliation response', async () => {
    const response = {
      outcome: 'SESSION_COMMITTED',
      contextRevision: '2',
      originalRevision: '1',
    };

    const pending = firstValueFrom(
      api.status(OPERATION, 'EMAIL_LOGIN'),
    );

    http.expectOne(`${BASE}/coordinated/operation/status`)
      .flush(response);

    expect(await pending).toEqual(response);
  });



  describe('authoritative FAILED status request binding', () => {
    const url = BASE + '/coordinated/operation/status';

    const response = {
      outcome: 'FAILED',
      contextRevision: '1',
      originalRevision: '1',
    };

    function expectNoMutation(): void {
      http.expectNone(url);
      http.expectNone(
        BASE + '/coordinated/operation/finalize-failure',
      );
      http.expectNone(BASE + '/coordinated/login');
      http.expectNone(BASE + '/login');
      http.expectNone(BASE + '/coordinated/session/recover');
      http.expectNone(BASE + '/coordinated/session/acknowledge');
    }

    it('accepts exact email-login failure evidence', async () => {
      const pending = firstValueFrom(
        api.status(OPERATION, 'EMAIL_LOGIN'),
      );

      const req = http.expectOne(url);

      expect(req.request.method).toBe('POST');

      expect(req.request.body).toEqual({
        ...OPERATION,
        kind: 'EMAIL_LOGIN',
      });

      expect(req.request.withCredentials).toBe(true);
      expect(req.request.context.get(AUTH_REQUIRED)).toBe(false);
      expect(req.request.headers.has('Authorization')).toBe(false);

      req.flush(response);

      const result = await pending;

      expect(result).toEqual(response);
      expect(Object.isFrozen(result)).toBe(true);

      expectNoMutation();
    });

    it.each([
      'GOOGLE_CHALLENGE',
      'GOOGLE_LOGIN',
      'GOOGLE_ENROLLMENT',
      'SESSION_REFRESH',
      'SESSION_RESTORE',
    ] as const)(
      'rejects FAILED for unrelated operation kind %s',
      async kind => {
        const pending = firstValueFrom(
          api.status(OPERATION, kind),
        );

        const rejection = expect(pending).rejects
          .toBeInstanceOf(AuthResponseValidationError);

        http.expectOne(url).flush(response);

        await rejection;

        expectNoMutation();
      },
    );

    it.each([
      '0',
      '2',
      '3',
      '9223372036854775807',
      '',
      '-1',
      '01',
      '1.0',
      '1\n',
      '9223372036854775808',
    ])(
      'rejects incorrect or malformed response revision %#',
      async contextRevision => {
        const pending = firstValueFrom(
          api.status(OPERATION, 'EMAIL_LOGIN'),
        );

        const rejection = expect(pending).rejects
          .toBeInstanceOf(AuthResponseValidationError);

        http.expectOne(url).flush({
          ...response,
          contextRevision,
        });

        await rejection;

        expectNoMutation();
      },
    );

    it('rejects FAILED for an exact revision-zero request', async () => {
      const pending = firstValueFrom(
        api.status({
          ...OPERATION,
          contextRevision: '0',
        }, 'EMAIL_LOGIN'),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush({
        outcome: 'FAILED',
        contextRevision: '0',
      });

      await rejection;

      expectNoMutation();
    });

    it('rejects positive FAILED revision for a revision-zero request', async () => {
      const pending = firstValueFrom(
        api.status({
          ...OPERATION,
          contextRevision: '0',
        }, 'EMAIL_LOGIN'),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush(response);

      await rejection;

      expectNoMutation();
    });

    it('accepts the maximum canonical bound revision', async () => {
      const contextRevision = '9223372036854775807';

      const pending = firstValueFrom(
        api.status({
          ...OPERATION,
          contextRevision,
        }, 'EMAIL_LOGIN'),
      );

      const expected = {
        outcome: 'FAILED',
        contextRevision,
        originalRevision: contextRevision,
      };

      http.expectOne(url).flush(expected);

      expect(await pending).toEqual(expected);

      expectNoMutation();
    });

    it('retains the original request binding after caller mutation', async () => {
      const reference = { ...OPERATION };

      const pending = firstValueFrom(
        api.status(reference, 'EMAIL_LOGIN'),
      );

      const req = http.expectOne(url);

      reference.contextRevision = '2';
      reference.contextSlot = 'd'.repeat(64);
      reference.operationSlot = SLOT;

      expect(req.request.body).toEqual({
        ...OPERATION,
        kind: 'EMAIL_LOGIN',
      });

      req.flush(response);

      expect(await pending).toEqual(response);

      expectNoMutation();
    });

    it('rejects a response matching only the mutated reference', async () => {
      const reference = { ...OPERATION };

      const pending = firstValueFrom(
        api.status(reference, 'EMAIL_LOGIN'),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      reference.contextRevision = '2';

      http.expectOne(url).flush({
        outcome: 'FAILED',
        contextRevision: '2',
        originalRevision: '2',
      });

      await rejection;

      expectNoMutation();
    });

    it.each([
      {},
      { outcome: 'FAILED' },
      { contextRevision: '1' },
      { ...response, contextRevision: 1 },
      { ...response, contextRevision: null },
      { ...response, operationId: ID },
      { ...response, accessToken: JWT },
      { ...response, unexpected: true },
      [],
      'FAILED',
    ])(
      'rejects malformed or excessive response data %#',
      async value => {
        const pending = firstValueFrom(
          api.status(OPERATION, 'EMAIL_LOGIN'),
        );

        const rejection = expect(pending).rejects
          .toBeInstanceOf(AuthResponseValidationError);

        http.expectOne(url).flush(value);

        await rejection;

        expectNoMutation();
      },
    );

    it.each([
      ['PENDING', 'EMAIL_LOGIN', '1'],
      ['SESSION_COMMITTED', 'EMAIL_LOGIN', '2'],
      ['ACCOUNT_COMMITTED', 'GOOGLE_ENROLLMENT', '1'],
      ['REPLAY_REVOKED', 'SESSION_REFRESH', '2'],
      ['ACKNOWLEDGED', 'EMAIL_LOGIN', '2'],
      ['RECOVERED', 'EMAIL_LOGIN', '3'],
      ['HANDED_OFF', 'GOOGLE_LOGIN', '1'],
      ['SUPERSEDED', 'EMAIL_LOGIN', '2'],
    ] as const)(
      'preserves existing non-FAILED status %s',
      async (outcome, kind, contextRevision) => {
        const pending = firstValueFrom(
          api.status(OPERATION, kind),
        );

        const expected = {
          outcome,
          contextRevision,
          originalRevision: '1',
        };

        http.expectOne(url).flush(expected);

        expect(await pending).toEqual(expected);

        expectNoMutation();
      },
    );

    it.each([
      undefined, null, '0', '01', '2',
      '9223372036854775808',
    ])('rejects invalid FAILED original revision %#',
      async originalRevision => {
        const pending = firstValueFrom(
          api.status(OPERATION, 'EMAIL_LOGIN'),
        );

        const rejection = expect(pending).rejects
          .toBeInstanceOf(AuthResponseValidationError);

        http.expectOne(url).flush({
          ...response,
          originalRevision,
        });

        await rejection;
        expectNoMutation();
      },
    );

    it('preserves advanced revision for committed sessions', async () => {
      const pending = firstValueFrom(
        api.status(OPERATION, 'SESSION_REFRESH'),
      );

      const expected = {
        outcome: 'SESSION_COMMITTED',
        contextRevision: '2',
        originalRevision: '1',
      };

      http.expectOne(url).flush(expected);

      expect(await pending).toEqual(expected);

      expectNoMutation();
    });

    it.each([400, 401, 403, 409, 429, 500, 503])(
      'does not treat HTTP error %s as failure evidence',
      async status => {
        const pending = firstValueFrom(
          api.status(OPERATION, 'EMAIL_LOGIN'),
        );

        const rejection = expect(pending).rejects
          .toMatchObject({ status });

        http.expectOne(url).flush(response, {
          status,
          statusText: 'Fixture error',
        });

        await rejection;

        expectNoMutation();
      },
    );

    it('does not retry after an interrupted status request', async () => {
      const pending = firstValueFrom(
        api.status(OPERATION, 'EMAIL_LOGIN'),
      );

      const rejection = expect(pending).rejects
        .toMatchObject({ status: 0 });

      http.expectOne(url).error(
        new ProgressEvent('error'),
      );

      await rejection;

      expectNoMutation();
    });
  });

  describe('email login failure finalization', () => {
    const url =
      BASE + '/coordinated/operation/finalize-failure';

    const response = {
      outcome: 'FAILED',
      contextRevision: '1',
    };

    it('accepts exact authoritative failure confirmation', async () => {
      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(OPERATION),
      );

      const req = http.expectOne(url);

      expect(req.request.body).toEqual({
        ...OPERATION,
        kind: 'EMAIL_LOGIN',
      });

      req.flush(response);

      const result = await pending;

      expect(result).toEqual(response);
      expect(Object.isFrozen(result)).toBe(true);

      http.expectNone(BASE + '/coordinated/login');
      http.expectNone(BASE + '/login');
      http.expectNone(BASE + '/coordinated/operation/status');
    });

    it('binds confirmation to the captured request revision', async () => {
      const operation = { ...OPERATION };

      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(operation),
      );

      const req = http.expectOne(url);

      operation.contextRevision = '2';
      operation.operationSlot = SLOT;

      expect(req.request.body).toEqual({
        ...OPERATION,
        kind: 'EMAIL_LOGIN',
      });

      req.flush(response);

      expect(await pending).toEqual(response);
    });

    it('rejects a response matching only a mutated reference', async () => {
      const operation = { ...OPERATION };

      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(operation),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      const req = http.expectOne(url);

      operation.contextRevision = '2';

      req.flush({
        outcome: 'FAILED',
        contextRevision: '2',
      });

      await rejection;
    });

    it('supports the maximum canonical revision', async () => {
      const contextRevision = '9223372036854775807';

      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure({
          ...OPERATION,
          contextRevision,
        }),
      );

      const expected = {
        outcome: 'FAILED',
        contextRevision,
      };

      http.expectOne(url).flush(expected);

      expect(await pending).toEqual(expected);
    });

    it.each([
      'PENDING',
      'SESSION_COMMITTED',
      'ACCOUNT_COMMITTED',
      'ACKNOWLEDGED',
      'RECOVERED',
      'REPLAY_REVOKED',
      'HANDED_OFF',
      'SUPERSEDED',
      'failed',
      '',
    ])('rejects non-authoritative outcome %s', async outcome => {
      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(OPERATION),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush({
        ...response,
        outcome,
      });

      await rejection;
    });

    it.each([
      '0',
      '2',
      '01',
      '-1',
      '1.0',
      '1\n',
      '9223372036854775808',
      1,
      null,
    ])('rejects inconsistent response revision %#', async revision => {
      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(OPERATION),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush({
        ...response,
        contextRevision: revision,
      });

      await rejection;
    });

    it.each([
      { accessToken: JWT },
      { refreshToken: SECRET },
      { password: 'unexpected' },
      { operationId: ID },
      { user: {} },
      { sessionId: ID },
      { recoveryCredential: SECRET },
      { kind: 'EMAIL_LOGIN' },
    ])('rejects additional response fields %#', async patch => {
      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(OPERATION),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush({
        ...response,
        ...patch,
      });

      await rejection;
    });

    it.each([
      {},
      { outcome: 'FAILED' },
      { contextRevision: '1' },
      [],
      'FAILED',
    ])('rejects incomplete or malformed response %#', async value => {
      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(OPERATION),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush(value);

      await rejection;
    });

    it.each([
      '0',
      '',
      '-1',
      '01',
      '1.0',
      '1\n',
      '9223372036854775808',
    ])('rejects invalid request revision %# before HTTP', contextRevision => {
      expect(() => api.finalizeEmailLoginFailure({
        ...OPERATION,
        contextRevision,
      })).toThrow(AuthRequestValidationError);

      http.expectNone(url);
    });

    it.each([
      '',
      'A'.repeat(64),
      'b'.repeat(63),
      'g'.repeat(64),
    ])('rejects invalid context and operation slots %#', value => {
      expect(() => api.finalizeEmailLoginFailure({
        ...OPERATION,
        contextSlot: value,
      })).toThrow(AuthRequestValidationError);

      expect(() => api.finalizeEmailLoginFailure({
        ...OPERATION,
        operationSlot: value,
      })).toThrow(AuthRequestValidationError);

      http.expectNone(url);
    });

    it('rejects overlapping context and operation slots', () => {
      expect(() => api.finalizeEmailLoginFailure({
        ...OPERATION,
        operationSlot: CONTEXT.contextSlot,
      })).toThrow(AuthRequestValidationError);

      http.expectNone(url);
    });

    it('does not transmit unrelated caller fields', async () => {
      const operation = {
        ...OPERATION,
        kind: 'GOOGLE_LOGIN',
        password: 'unexpected',
        accessToken: JWT,
        recoveryCredential: SECRET,
      };

      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(operation),
      );

      const req = http.expectOne(url);

      expect(req.request.body).toEqual({
        ...OPERATION,
        kind: 'EMAIL_LOGIN',
      });

      req.flush(response);

      expect(await pending).toEqual(response);
    });

    it.each([400, 401, 403, 409, 429, 500, 503])(
      'does not treat HTTP %s as authoritative failure confirmation',
      async status => {
        const pending = firstValueFrom(
          api.finalizeEmailLoginFailure(OPERATION),
        );

        const rejection = expect(pending).rejects
          .toMatchObject({ status });

        http.expectOne(url).flush(response, {
          status,
          statusText: 'Fixture error',
        });

        await rejection;

        http.expectNone(url);
        http.expectNone(BASE + '/coordinated/login');
        http.expectNone(BASE + '/login');
        http.expectNone(BASE + '/coordinated/operation/status');
      },
    );

    it('does not retry or fall back after a network interruption', async () => {
      const pending = firstValueFrom(
        api.finalizeEmailLoginFailure(OPERATION),
      );

      const rejection = expect(pending).rejects
        .toMatchObject({ status: 0 });

      http.expectOne(url).error(
        new ProgressEvent('error'),
      );

      await rejection;

      http.expectNone(url);
      http.expectNone(BASE + '/coordinated/login');
      http.expectNone(BASE + '/login');
      http.expectNone(BASE + '/coordinated/operation/status');
    });
  });

  describe('authoritative session reconciliation', () => {
    const reference = {
      ...OPERATION,
      contextRevision: '2',
    };

    const response = {
      operationId: ID,
      userId: '18000000-0000-4000-8000-000000000003',
      sessionId: '18000000-0000-4000-8000-000000000004',
      contextRevision: '2',
      contextExpiresAt: '2027-01-14T00:00:00.000Z',
      sessionCreatedAt: '2026-12-15T00:00:00.000Z',
      sessionExpiresAt: '2027-01-14T00:00:00.000Z',
      refreshCookieSlot: SLOT,
      refreshGeneration: '0',
    };

    const url = BASE + '/coordinated/session/reconcile';

    it.each([
      'EMAIL_LOGIN',
      'GOOGLE_LOGIN',
      'GOOGLE_ENROLLMENT',
    ] as const)('accepts new-session metadata for %s', async kind => {
      const pending = firstValueFrom(
        api.reconcileSession(reference, kind),
      );

      http.expectOne(url).flush(response);

      expect(await pending).toEqual(response);
    });

    it.each([
      'SESSION_REFRESH',
      'SESSION_RESTORE',
    ] as const)('accepts rotated metadata for %s', async kind => {
      const rotated = {
        ...response,
        refreshGeneration: '1',
      };

      const pending = firstValueFrom(
        api.reconcileSession(reference, kind),
      );

      http.expectOne(url).flush(rotated);

      expect(await pending).toEqual(rotated);
    });

    it.each([
      { contextRevision: '3' },
      { contextRevision: '1' },
      { refreshCookieSlot: CONTEXT.contextSlot },
      { refreshCookieSlot: OPERATION.operationSlot },
      { refreshGeneration: '1' },
      { accessToken: 'unexpected' },
      { refreshToken: 'unexpected' },
      { user: {} },
    ])('rejects inconsistent response %#', async patch => {
      const pending = firstValueFrom(
        api.reconcileSession(reference, 'EMAIL_LOGIN'),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush({
        ...response,
        ...patch,
      });

      await rejection;
    });

    it.each([
      'SESSION_REFRESH',
      'SESSION_RESTORE',
    ] as const)('rejects generation zero for %s', async kind => {
      const pending = firstValueFrom(
        api.reconcileSession(reference, kind),
      );

      const rejection = expect(pending).rejects
        .toBeInstanceOf(AuthResponseValidationError);

      http.expectOne(url).flush(response);

      await rejection;
    });

    it.each(['0', '1', '02', '-1'])(
      'rejects invalid reconciliation revision %s',
      contextRevision => {
        expect(() => api.reconcileSession(
          { ...reference, contextRevision },
          'EMAIL_LOGIN',
        )).toThrow(AuthRequestValidationError);

        http.expectNone(url);
      },
    );

    it('rejects overlapping operation and context slots', () => {
      expect(() => api.reconcileSession({
        ...reference,
        operationSlot: reference.contextSlot,
      }, 'EMAIL_LOGIN'))
        .toThrow(AuthRequestValidationError);

      http.expectNone(url);
    });
  });

  it('accepts a valid Google challenge acknowledgement', async () => {
    const pending = firstValueFrom(
      api.acknowledgeGoogleChallenge(OPERATION, SLOT),
    );

    http.expectOne(`${BASE}/coordinated/google/challenge/acknowledge`)
      .flush({ acknowledged: true });

    expect(await pending).toEqual({ acknowledged: true });
  });

  for (const invalidRevision of [
    '', '-1', '01', '1.0', '1\n',
    '9223372036854775808',
  ]) {
    it(`rejects invalid revision ${JSON.stringify(invalidRevision)}`, () => {
      expect(() => api.prepareOperation({
        ...CONTEXT,
        contextRevision: invalidRevision,
      }, 'EMAIL_LOGIN')).toThrow(AuthRequestValidationError);
    });
  }

  for (const invalidSlot of [
    '', 'A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64),
  ]) {
    it(`rejects invalid slot ${invalidSlot}`, () => {
      expect(() => api.confirmContext(invalidSlot))
        .toThrow(AuthRequestValidationError);
    });
  }

  it('rejects overlapping context and operation slots', () => {
    expect(() => api.login({
      ...OPERATION,
      operationSlot: CONTEXT.contextSlot,
    }, 'fixture_user', 'password'))
      .toThrow(AuthRequestValidationError);
  });

  it('rejects overlapping refresh and operation slots', () => {
    expect(() => api.restore(OPERATION, OPERATION.operationSlot))
      .toThrow(AuthRequestValidationError);
  });

  it('rejects overlapping challenge and context slots', () => {
    expect(() => api.acknowledgeGoogleChallenge(
      OPERATION, CONTEXT.contextSlot,
    )).toThrow(AuthRequestValidationError);
  });

  it('rejects oversized Google credentials before HTTP', () => {
    expect(() => api.googleLogin(
      OPERATION, SLOT, SECRET, `${'a'.repeat(8193)}.b.c`,
    )).toThrow(AuthRequestValidationError);
  });

  it('rejects malformed Google nonce before HTTP', () => {
    expect(() => api.googleLogin(
      OPERATION, SLOT, 'B'.repeat(43), JWT,
    )).toThrow(AuthRequestValidationError);
  });

  it('rejects malformed signed refresh evidence', () => {
    expect(() => api.refresh(OPERATION, SLOT, 'invalid'))
      .toThrow(AuthRequestValidationError);
  });

  it('rejects an empty login password', () => {
    expect(() => api.login(OPERATION, 'fixture_user', ''))
      .toThrow(AuthRequestValidationError);
  });
});
