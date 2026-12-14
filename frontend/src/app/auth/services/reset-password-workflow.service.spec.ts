import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  EMPTY,
  Subject,
  of,
  throwError,
} from 'rxjs';

import { AuthApiService } from './auth-api.service';

import {
  AuthSessionService,
} from './auth-session.service';

import {
  SessionReconciliationService,
} from './session-reconciliation.service';


import {
  ResetPasswordWorkflowService,
} from './reset-password-workflow.service';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

const TOKEN = 'A'.repeat(43);
const SECOND_TOKEN = 'B'.repeat(42) + 'A';
const PASSWORD = 'NewPassword123!';

describe('ResetPasswordWorkflowService', () => {
  let service: ResetPasswordWorkflowService;

  let session: AuthSessionService;

  const reconciliation = {
    reconcileCurrentSession: vi.fn(),
  };


  const api = {
    resetPassword: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
    refreshBound: vi.fn(),
    recoverSession: vi.fn(),
    me: vi.fn(),
  };

  beforeEach(() => {
    reconciliation.reconcileCurrentSession.mockReset();

    reconciliation.reconcileCurrentSession
      .mockResolvedValue('NO_SESSION');

    for (const mock of Object.values(api)) {
      mock.mockReset();
    }

    TestBed.configureTestingModule({
      providers: [
        ResetPasswordWorkflowService,
        {
          provide: SessionReconciliationService,
          useValue: reconciliation,
        },

        {
          provide: AuthApiService,
          useValue: api,
        },
      ],
    });

    service = TestBed.inject(
      ResetPasswordWorkflowService,
    );

    session = TestBed.inject(AuthSessionService);

  });

  afterEach(() => {
    expect(api.login).not.toHaveBeenCalled();
    expect(api.logout).not.toHaveBeenCalled();
    expect(api.refresh).not.toHaveBeenCalled();
    expect(api.refreshBound).not.toHaveBeenCalled();
    expect(api.recoverSession).not.toHaveBeenCalled();
    expect(api.me).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
  });

  it('submits exactly the validated credentials', async () => {
    api.resetPassword.mockReturnValue(
      of({ reset: true }),
    );

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'RESET' });

    expect(api.resetPassword).toHaveBeenCalledTimes(1);

    expect(api.resetPassword).toHaveBeenCalledWith({
      token: TOKEN,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
  });

  it.each([
    null,
    undefined,
    false,
    true,
    123,
    {},
    [],
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + 'B',
    TOKEN + ' ',
    ' ' + TOKEN,
    '#token=' + TOKEN,
    TOKEN + '&other=value',
    'A'.repeat(42) + '=',
    'A'.repeat(42) + '/',
    'A'.repeat(42) + '+',
  ])('rejects invalid tokens without HTTP', async token => {
    expect(
      await service.reset(token, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'INVALID_LINK' });

    expect(api.resetPassword).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    true,
    123,
    {},
    [],
    '',
    '1234567',
    ' '.repeat(8),
    'a'.repeat(129),
    '😀'.repeat(129),
    'password\n123',
    'password\t123',
    'password\u0000123',
    'password\uD800123',
    'password\uDC00123',
  ])('rejects invalid passwords without HTTP', async password => {
    expect(
      await service.reset(TOKEN, password, password),
    ).toEqual({ kind: 'INVALID_PASSWORD' });

    expect(api.resetPassword).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    false,
    123,
    {},
    [],
    '',
    PASSWORD + ' ',
    ' ' + PASSWORD,
    PASSWORD.toLowerCase(),
    'DifferentPassword123!',
  ])('requires exact confirmation', async confirmation => {
    expect(
      await service.reset(TOKEN, PASSWORD, confirmation),
    ).toEqual({ kind: 'PASSWORD_MISMATCH' });

    expect(api.resetPassword).not.toHaveBeenCalled();
  });

  it.each([
    'a'.repeat(8),
    'a'.repeat(128),
    '😀'.repeat(8),
    '😀'.repeat(128),
    '  Password123!  ',
    'Password with spaces',
  ])('preserves valid passwords exactly', async password => {
    api.resetPassword.mockReturnValue(
      of({ reset: true }),
    );

    expect(
      await service.reset(TOKEN, password, password),
    ).toEqual({ kind: 'RESET' });

    expect(api.resetPassword).toHaveBeenCalledWith({
      token: TOKEN,
      password,
      confirmPassword: password,
    });
  });

  it.each([
    [400, 'INVALID_LINK'],
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
    [0, 'UNCONFIRMED'],
    [401, 'UNCONFIRMED'],
    [403, 'UNCONFIRMED'],
    [404, 'UNCONFIRMED'],
    [409, 'UNCONFIRMED'],
    [500, 'UNCONFIRMED'],
    [502, 'UNCONFIRMED'],
    [504, 'UNCONFIRMED'],
  ] as const)('maps HTTP %s safely', async (status, kind) => {
    api.resetPassword.mockReturnValue(
      throwError(() => new HttpErrorResponse({
        status,
        error: {
          token: TOKEN,
          password: PASSWORD,
          message: 'private information',
        },
      })),
    );

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind });

    expect(api.resetPassword).toHaveBeenCalledTimes(1);
  });

  it.each([
    null,
    undefined,
    true,
    false,
    {},
    [],
    { reset: false },
    { reset: 'true' },
    { reset: 1 },
    { verified: true },
    { reset: true, token: TOKEN },
    { reset: true, userId: 'unexpected' },
    { reset: true, accessToken: 'unexpected' },
  ])('rejects malformed success responses', async response => {
    api.resetPassword.mockReturnValue(of(response));

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'INVALID_RESPONSE' });
  });

  it('handles strict transport parser errors', async () => {
    api.resetPassword.mockReturnValue(
      throwError(() => new AuthResponseValidationError()),
    );

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'INVALID_RESPONSE' });
  });

  it('fails closed for an empty response stream', async () => {
    api.resetPassword.mockReturnValue(EMPTY);

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'UNCONFIRMED' });
  });

  it('handles synchronous transport failures', async () => {
    api.resetPassword.mockImplementation(() => {
      throw new Error('private information');
    });

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'UNCONFIRMED' });
  });

  it('blocks duplicate and competing reset submissions', async () => {
    const response = new Subject<unknown>();

    api.resetPassword.mockReturnValue(response);

    const first = service.reset(
      TOKEN, PASSWORD, PASSWORD,
    );

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'BUSY' });

    expect(
      await service.reset(
        SECOND_TOKEN,
        'DifferentPassword123!',
        'DifferentPassword123!',
      ),
    ).toEqual({ kind: 'BUSY' });

    expect(api.resetPassword).toHaveBeenCalledTimes(1);

    response.next({ reset: true });
    response.complete();

    expect(await first).toEqual({ kind: 'RESET' });
  });

  it('releases the pending lock after success', async () => {
    api.resetPassword.mockReturnValue(
      of({ reset: true }),
    );

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'RESET' });

    expect(
      await service.reset(
        SECOND_TOKEN, PASSWORD, PASSWORD,
      ),
    ).toEqual({ kind: 'RESET' });

    expect(api.resetPassword).toHaveBeenCalledTimes(2);
  });

  it('releases the pending lock after failure', async () => {
    api.resetPassword.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({
        status: 503,
      })),
    );

    api.resetPassword.mockReturnValueOnce(
      of({ reset: true }),
    );

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'UNAVAILABLE' });

    expect(
      await service.reset(
        SECOND_TOKEN, PASSWORD, PASSWORD,
      ),
    ).toEqual({ kind: 'RESET' });

    expect(api.resetPassword).toHaveBeenCalledTimes(2);
  });

  it('never automatically retries an uncertain mutation', async () => {
    api.resetPassword.mockReturnValue(
      throwError(() => new HttpErrorResponse({
        status: 0,
      })),
    );

    expect(
      await service.reset(TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'UNCONFIRMED' });

    expect(api.resetPassword).toHaveBeenCalledTimes(1);
  });

  it('returns no credential or account information', async () => {
    api.resetPassword.mockReturnValue(
      of({ reset: true }),
    );

    const result = await service.reset(
      TOKEN, PASSWORD, PASSWORD,
    );

    expect(Object.keys(result)).toEqual(['kind']);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
  });

  it('reconciles exactly once after confirmed reset', async () => {
    api.resetPassword.mockReturnValue(of({ reset: true }));

    expect(await service.reset(TOKEN, PASSWORD, PASSWORD))
      .toEqual({ kind: 'RESET' });

    expect(reconciliation.reconcileCurrentSession)
      .toHaveBeenCalledTimes(1);

    expect(api.resetPassword).toHaveBeenCalledTimes(1);
  });

  it.each([0, 401, 403, 409, 500, 502, 503, 504])(
    'reconciles potentially committed HTTP %s outcomes',
    async status => {
      api.resetPassword.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status })),
      );

      await service.reset(TOKEN, PASSWORD, PASSWORD);

      expect(reconciliation.reconcileCurrentSession)
        .toHaveBeenCalledTimes(1);

      expect(api.resetPassword).toHaveBeenCalledTimes(1);
    },
  );

  it.each([400, 429])(
    'does not reconcile rejected HTTP %s requests',
    async status => {
      api.resetPassword.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status })),
      );

      await service.reset(TOKEN, PASSWORD, PASSWORD);

      expect(reconciliation.reconcileCurrentSession)
        .not.toHaveBeenCalled();
    },
  );

  it('does not reconcile locally invalid input', async () => {
    await service.reset('invalid', PASSWORD, PASSWORD);
    await service.reset(TOKEN, 'short', 'short');
    await service.reset(TOKEN, PASSWORD, 'Different123!');

    expect(api.resetPassword).not.toHaveBeenCalled();

    expect(reconciliation.reconcileCurrentSession)
      .not.toHaveBeenCalled();
  });

  it('reconciles malformed success responses', async () => {
    api.resetPassword.mockReturnValue(of({ reset: false }));

    expect(await service.reset(TOKEN, PASSWORD, PASSWORD))
      .toEqual({ kind: 'INVALID_RESPONSE' });

    expect(reconciliation.reconcileCurrentSession)
      .toHaveBeenCalledTimes(1);
  });

  it('reconciles empty transport responses', async () => {
    api.resetPassword.mockReturnValue(EMPTY);

    expect(await service.reset(TOKEN, PASSWORD, PASSWORD))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(reconciliation.reconcileCurrentSession)
      .toHaveBeenCalledTimes(1);
  });

  it('reconciles synchronous transport failures', async () => {
    api.resetPassword.mockImplementation(() => {
      throw new Error('Unavailable');
    });

    expect(await service.reset(TOKEN, PASSWORD, PASSWORD))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(reconciliation.reconcileCurrentSession)
      .toHaveBeenCalledTimes(1);
  });

  it('rejects reset during another exclusive operation', async () => {
    let release!: () => void;

    const existing = session.runExclusiveSessionOperation(
      () => new Promise<void>(resolve => {
        release = resolve;
      }),
    );

    try {
      expect(await service.reset(TOKEN, PASSWORD, PASSWORD))
        .toEqual({ kind: 'BUSY' });

      expect(api.resetPassword).not.toHaveBeenCalled();

      expect(reconciliation.reconcileCurrentSession)
        .not.toHaveBeenCalled();
    } finally {
      release();
      await existing;
    }

    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('holds exclusive execution during the reset request', async () => {
    const response = new Subject<unknown>();

    api.resetPassword.mockReturnValue(response);

    const pending = service.reset(TOKEN, PASSWORD, PASSWORD);

    expect(session.isExclusiveOperationPending()).toBe(true);

    const competing = vi.fn(async () => 'unexpected');

    expect(
      await session.runExclusiveSessionOperation(competing),
    ).toEqual({ kind: 'BUSY' });

    expect(competing).not.toHaveBeenCalled();

    response.next({ reset: true });
    response.complete();

    expect(await pending).toEqual({ kind: 'RESET' });

    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('holds both locks until reconciliation finishes', async () => {
    let release!: (value: string) => void;

    const validation = new Promise<string>(resolve => {
      release = resolve;
    });

    api.resetPassword.mockReturnValue(of({ reset: true }));

    reconciliation.reconcileCurrentSession
      .mockReturnValue(validation);

    const pending = service.reset(TOKEN, PASSWORD, PASSWORD);

    await vi.waitFor(() => {
      expect(reconciliation.reconcileCurrentSession)
        .toHaveBeenCalledTimes(1);
    });

    expect(session.isExclusiveOperationPending()).toBe(true);

    expect(
      await service.reset(SECOND_TOKEN, PASSWORD, PASSWORD),
    ).toEqual({ kind: 'BUSY' });

    expect(api.resetPassword).toHaveBeenCalledTimes(1);

    release('PRESERVED');

    expect(await pending).toEqual({ kind: 'RESET' });

    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it.each([
    'NO_SESSION',
    'PRESERVED',
    'RESTRICTED',
    'SUPERSEDED',
  ])(
    'does not expose reconciliation result %s',
    async result => {
      api.resetPassword.mockReturnValue(of({ reset: true }));

      reconciliation.reconcileCurrentSession
        .mockResolvedValue(result);

      expect(await service.reset(TOKEN, PASSWORD, PASSWORD))
        .toEqual({ kind: 'RESET' });

      expect(api.resetPassword).toHaveBeenCalledTimes(1);
    },
  );

  it('handles unexpected reconciliation failure without mutation retry', async () => {
    api.resetPassword.mockReturnValue(of({ reset: true }));

    reconciliation.reconcileCurrentSession
      .mockRejectedValue(new Error('Unexpected failure'));

    expect(await service.reset(TOKEN, PASSWORD, PASSWORD))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(api.resetPassword).toHaveBeenCalledTimes(1);

    expect(session.isExclusiveOperationPending()).toBe(false);
  });

  it('releases execution after a rejected reset link', async () => {
    api.resetPassword.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 400 })),
    );

    expect(await service.reset(TOKEN, PASSWORD, PASSWORD))
      .toEqual({ kind: 'INVALID_LINK' });

    expect(session.isExclusiveOperationPending()).toBe(false);

    expect(reconciliation.reconcileCurrentSession)
      .not.toHaveBeenCalled();
  });
});
