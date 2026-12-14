import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import {
  EMPTY,
  of,
  Subject,
  throwError,
} from 'rxjs';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuthApiService } from './auth-api.service';

import {
  AuthResponseValidationError,
} from '../models/auth-response.validation';

import {
  RESEND_VERIFICATION_MESSAGE,
  RESEND_VERIFICATION_COOLDOWN_MS,
  ResendVerificationWorkflowService,
} from './resend-verification-workflow.service';

const EMAIL = 'player@example.com';

const RESPONSE = {
  message: RESEND_VERIFICATION_MESSAGE,
};

describe('ResendVerificationWorkflowService', () => {
  let service: ResendVerificationWorkflowService;
  let api: {
    resendVerification: ReturnType<typeof vi.fn>;
  };
  let now: number;

  beforeEach(() => {
    now = 1000;

    vi.spyOn(performance, 'now')
      .mockImplementation(() => now);

    api = {
      resendVerification: vi.fn()
        .mockReturnValue(of(RESPONSE)),
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthApiService,
          useValue: api,
        },
      ],
    });

    service = TestBed.inject(
      ResendVerificationWorkflowService,
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('starts without a pending request or cooldown', () => {
    expect(service.isPending()).toBe(false);
    expect(service.remainingCooldownSeconds()).toBe(0);
  });

  it('uses the approved cooldown duration', () => {
    expect(RESEND_VERIFICATION_COOLDOWN_MS).toBe(60_000);
  });

  it('accepts the generic response without claiming delivery', async () => {
    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'ACCEPTED' });

    expect(api.resendVerification)
      .toHaveBeenCalledExactlyOnceWith({ email: EMAIL });

    expect(service.isPending()).toBe(false);
    expect(service.remainingCooldownSeconds()).toBe(60);
  });

  it('trims surrounding email whitespace', async () => {
    await service.resend('  ' + EMAIL + '  ');

    expect(api.resendVerification)
      .toHaveBeenCalledExactlyOnceWith({ email: EMAIL });
  });

  it.each([
    null,
    undefined,
    123,
    {},
    [],
    '',
    ' ',
    'invalid',
    '@example.com',
    'player@',
    'player@example',
    'a..b@example.com',
    'a b@example.com',
    'player@example..com',
    'player@-example.com',
    'a'.repeat(65) + '@example.com',
    'player\n@example.com',
  ])('rejects invalid email input: %j', async value => {
    expect(await service.resend(value))
      .toEqual({ kind: 'INVALID_EMAIL' });

    expect(api.resendVerification).not.toHaveBeenCalled();
    expect(service.remainingCooldownSeconds()).toBe(0);
  });

  it('blocks repeated requests during cooldown', async () => {
    await service.resend(EMAIL);

    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'COOLDOWN' });

    expect(api.resendVerification).toHaveBeenCalledTimes(1);
  });

  it('does not bypass cooldown by changing email', async () => {
    await service.resend(EMAIL);

    expect(await service.resend('other@example.com'))
      .toEqual({ kind: 'COOLDOWN' });

    expect(api.resendVerification).toHaveBeenCalledTimes(1);
  });

  it('rounds the remaining duration upwards', async () => {
    await service.resend(EMAIL);

    now += 59_999;

    expect(service.remainingCooldownSeconds()).toBe(1);
  });

  it('permits another request at the exact boundary', async () => {
    await service.resend(EMAIL);

    now += 60_000;

    expect(service.remainingCooldownSeconds()).toBe(0);

    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'ACCEPTED' });

    expect(api.resendVerification).toHaveBeenCalledTimes(2);
  });

  it('never returns negative cooldown values', async () => {
    await service.resend(EMAIL);

    now += 120_000;

    expect(service.remainingCooldownSeconds()).toBe(0);
  });

  it('blocks simultaneous requests across email addresses', async () => {
    const pending = new Subject<unknown>();

    api.resendVerification.mockReturnValue(pending);

    const first = service.resend(EMAIL);

    expect(service.isPending()).toBe(true);

    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'BUSY' });

    expect(await service.resend('other@example.com'))
      .toEqual({ kind: 'BUSY' });

    expect(api.resendVerification).toHaveBeenCalledTimes(1);

    pending.next(RESPONSE);
    pending.complete();

    expect(await first).toEqual({ kind: 'ACCEPTED' });
    expect(service.isPending()).toBe(false);
  });

  it('starts cooldown when the request settles', async () => {
    const pending = new Subject<unknown>();

    api.resendVerification.mockReturnValue(pending);

    const result = service.resend(EMAIL);

    now += 90_000;

    pending.next(RESPONSE);
    pending.complete();

    await result;

    expect(service.remainingCooldownSeconds()).toBe(60);
  });

  it.each([
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
    [0, 'UNCONFIRMED'],
    [400, 'UNCONFIRMED'],
    [401, 'UNCONFIRMED'],
    [403, 'UNCONFIRMED'],
    [404, 'UNCONFIRMED'],
    [500, 'UNCONFIRMED'],
  ])('classifies HTTP %i without exposing details', async (status, kind) => {
    api.resendVerification.mockReturnValue(
      throwError(() => new HttpErrorResponse({
        status: Number(status),
        error: {
          message: 'Private account information',
        },
      })),
    );

    expect(await service.resend(EMAIL))
      .toEqual({ kind });

    expect(service.isPending()).toBe(false);
    expect(service.remainingCooldownSeconds()).toBe(60);
    expect(api.resendVerification).toHaveBeenCalledTimes(1);
  });

  it.each([
    null,
    undefined,
    '',
    [],
    {},
    { message: '' },
    { message: 123 },
    { message: 'Account does not exist' },
    { message: 'Email already verified' },
    { message: RESEND_VERIFICATION_MESSAGE, exists: true },
    { message: RESEND_VERIFICATION_MESSAGE, token: 'secret' },
  ])('rejects malformed or non-generic responses: %j', async response => {
    api.resendVerification.mockReturnValue(of(response));

    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'INVALID_RESPONSE' });

    expect(service.remainingCooldownSeconds()).toBe(60);
    expect(service.isPending()).toBe(false);
  });

  it('handles transport response validation failures', async () => {
    api.resendVerification.mockReturnValue(
      throwError(() => new AuthResponseValidationError()),
    );

    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'INVALID_RESPONSE' });
  });

  it('handles an empty response stream', async () => {
    api.resendVerification.mockReturnValue(EMPTY);

    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(service.isPending()).toBe(false);
    expect(service.remainingCooldownSeconds()).toBe(60);
  });

  it('handles synchronous transport failures', async () => {
    api.resendVerification.mockImplementation(() => {
      throw new Error('Private transport information');
    });

    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'UNCONFIRMED' });

    expect(service.isPending()).toBe(false);
    expect(service.remainingCooldownSeconds()).toBe(60);
  });

  it('does not automatically retry a failed request', async () => {
    api.resendVerification.mockReturnValue(
      throwError(() => new Error('Network failure')),
    );

    await service.resend(EMAIL);

    now += 120_000;

    expect(api.resendVerification).toHaveBeenCalledTimes(1);
  });

  it('allows an explicit retry after an unconfirmed outcome', async () => {
    api.resendVerification.mockReturnValueOnce(
      throwError(() => new Error('Network failure')),
    );

    await service.resend(EMAIL);

    now += 60_000;

    expect(await service.resend(EMAIL))
      .toEqual({ kind: 'ACCEPTED' });

    expect(api.resendVerification).toHaveBeenCalledTimes(2);
  });

  it('shares cooldown across consumers of the root service', async () => {
    await service.resend(EMAIL);

    const anotherConsumer = TestBed.inject(
      ResendVerificationWorkflowService,
    );

    expect(anotherConsumer).toBe(service);

    expect(await anotherConsumer.resend(EMAIL))
      .toEqual({ kind: 'COOLDOWN' });
  });

  it('does not expose submitted email through public properties', async () => {
    await service.resend(EMAIL);

    expect(JSON.stringify(service)).not.toContain(EMAIL);
    expect(Object.keys(service)).toEqual([]);
  });
});
