import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import {
  beforeEach,
  afterEach,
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
  EmailVerificationWorkflowService,
} from './email-verification-workflow.service';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

const TOKEN = 'A'.repeat(43);
const SECOND_TOKEN = 'B'.repeat(42) + 'A';

describe('EmailVerificationWorkflowService', () => {
  let service: EmailVerificationWorkflowService;

  const api = {
    verifyEmail: vi.fn(),
  };

  beforeEach(() => {
    api.verifyEmail.mockReset();

    TestBed.configureTestingModule({
      providers: [
        EmailVerificationWorkflowService,
        {
          provide: AuthApiService,
          useValue: api,
        },
      ],
    });

    service = TestBed.inject(
      EmailVerificationWorkflowService,
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('submits exactly the validated token', async () => {
    api.verifyEmail.mockReturnValue(
      of({ verified: true }),
    );

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'VERIFIED',
    });

    expect(api.verifyEmail).toHaveBeenCalledTimes(1);

    expect(api.verifyEmail).toHaveBeenCalledWith({
      token: TOKEN,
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
  ])('rejects invalid input without transport', async token => {
    expect(await service.verify(token)).toEqual({
      kind: 'INVALID_LINK',
    });

    expect(api.verifyEmail).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'INVALID_LINK'],
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
    [0, 'UNCONFIRMED'],
    [401, 'UNCONFIRMED'],
    [403, 'UNCONFIRMED'],
    [500, 'UNCONFIRMED'],
    [502, 'UNCONFIRMED'],
    [504, 'UNCONFIRMED'],
  ] as const)(
    'maps HTTP %s to %s',
    async (status, kind) => {
      api.verifyEmail.mockReturnValue(
        throwError(() => new HttpErrorResponse({
          status,
          error: {
            token: TOKEN,
            message: 'private information',
          },
        })),
      );

      expect(await service.verify(TOKEN)).toEqual({
        kind,
      });

      expect(api.verifyEmail).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    null,
    undefined,
    true,
    false,
    {},
    [],
    { verified: false },
    { verified: 'true' },
    { verified: 1 },
    { verified: true, token: TOKEN },
  ])('rejects malformed responses', async response => {
    api.verifyEmail.mockReturnValue(of(response));

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'INVALID_RESPONSE',
    });
  });

  it('handles transport response validation errors', async () => {
    api.verifyEmail.mockReturnValue(
      throwError(() => new AuthResponseValidationError()),
    );

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'INVALID_RESPONSE',
    });
  });

  it('fails closed for an empty response stream', async () => {
    api.verifyEmail.mockReturnValue(EMPTY);

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'UNCONFIRMED',
    });
  });

  it('handles synchronous transport failures', async () => {
    api.verifyEmail.mockImplementation(() => {
      throw new Error('private information');
    });

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'UNCONFIRMED',
    });
  });

  it('blocks simultaneous duplicate submissions', async () => {
    const response = new Subject<unknown>();

    api.verifyEmail.mockReturnValue(response);

    const first = service.verify(TOKEN);

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'BUSY',
    });

    expect(api.verifyEmail).toHaveBeenCalledTimes(1);

    response.next({ verified: true });
    response.complete();

    expect(await first).toEqual({
      kind: 'VERIFIED',
    });
  });

  it('blocks a different token while verification is pending', async () => {
    const response = new Subject<unknown>();

    api.verifyEmail.mockReturnValue(response);

    const first = service.verify(TOKEN);

    expect(await service.verify(SECOND_TOKEN)).toEqual({
      kind: 'BUSY',
    });

    expect(api.verifyEmail).toHaveBeenCalledTimes(1);

    response.next({ verified: true });
    response.complete();

    expect(await first).toEqual({
      kind: 'VERIFIED',
    });
  });

  it('releases the pending lock after success', async () => {
    api.verifyEmail.mockReturnValue(
      of({ verified: true }),
    );

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'VERIFIED',
    });

    expect(await service.verify(SECOND_TOKEN)).toEqual({
      kind: 'VERIFIED',
    });

    expect(api.verifyEmail).toHaveBeenCalledTimes(2);
  });

  it('releases the pending lock after failure', async () => {
    api.verifyEmail.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({
        status: 503,
      })),
    );

    api.verifyEmail.mockReturnValueOnce(
      of({ verified: true }),
    );

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'UNAVAILABLE',
    });

    expect(await service.verify(SECOND_TOKEN)).toEqual({
      kind: 'VERIFIED',
    });

    expect(api.verifyEmail).toHaveBeenCalledTimes(2);
  });

  it('does not automatically retry failed verification', async () => {
    api.verifyEmail.mockReturnValue(
      throwError(() => new HttpErrorResponse({
        status: 0,
      })),
    );

    expect(await service.verify(TOKEN)).toEqual({
      kind: 'UNCONFIRMED',
    });

    expect(api.verifyEmail).toHaveBeenCalledTimes(1);
  });

  it('returns no credential or account information', async () => {
    api.verifyEmail.mockReturnValue(
      of({ verified: true }),
    );

    const result = await service.verify(TOKEN);

    expect(Object.keys(result)).toEqual(['kind']);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});
