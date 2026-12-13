import 'reflect-metadata';

import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import type {
  GoogleAuthenticationWorkflowService,
} from '../workflow/google-authentication-workflow.service.js';

import type {
  GoogleChallengeCookieService,
} from '../google/google-challenge-cookie.service.js';

import type {
  GoogleEnrollmentCookieService,
} from '../google/google-enrollment-cookie.service.js';

import type {
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import type {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

import {
  AuthGoogleController,
} from './auth-google.controller.js';

const NONCE = Buffer.alloc(32, 1).toString('base64url');
const BINDING = Buffer.alloc(32, 2).toString('base64url');
const TOKEN = Buffer.alloc(32, 3).toString('base64url');
const ENROLLMENT_BINDING =
  Buffer.alloc(32, 4).toString('base64url');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

const BODY = Object.freeze({
  credential: 'aaa.bbb.ccc',
  nonce: NONCE,
});

const SESSION = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  accessToken: 'synthetic-access-token',
  tokenType: 'Bearer' as const,
  expiresIn: 900,
  refreshToken: Buffer.alloc(32, 5).toString('base64url'),
  sessionCreatedAt: '2026-12-11T12:00:00.000Z',
  sessionExpiresAt: '2027-01-10T12:00:00.000Z',
});

const TIMING = Object.freeze({
  remainingMs: 299000,
  observedAtMs: 100,
});

const ENROLLMENT = Object.freeze({
  fullName: 'Google Test User',
  token: TOKEN,
  browserBinding: ENROLLMENT_BINDING,
  expiresAt: '2026-12-11T12:05:00.000Z',
  timing: TIMING,
});

const AUTHENTICATED = Object.freeze({
  status: 'AUTHENTICATED',
  session: SESSION,
});

const REGISTRATION_REQUIRED = Object.freeze({
  status: 'REGISTRATION_REQUIRED',
  enrollment: ENROLLMENT,
});

const UNAVAILABLE =
  'Google authentication is temporarily unavailable.';

const INVALID = 'Invalid authentication credentials.';

function fixture(enabled = true) {
  const config = {
    google: enabled
      ? { clientId: 'synthetic-client-id' }
      : null,
  } as unknown as AuthConfig;

  const authenticate = vi.fn().mockResolvedValue(AUTHENTICATED);
  const read = vi.fn().mockReturnValue(BINDING);
  const setRefresh = vi.fn();
  const setEnrollment = vi.fn();
  const clearChallenge = vi.fn();
  const clearEnrollment = vi.fn();
  const revokeSession = vi.fn().mockResolvedValue({
    kind: 'REVOKED',
  });

  const getHeader = vi.fn<() =>
    string | number | string[] | undefined
  >().mockReturnValue(undefined);

  const setHeader = vi.fn();
  const removeHeader = vi.fn();

  const request = {
    query: Object.create(null),
    headers: {},
  } as unknown as Request;

  const response = {
    getHeader,
    setHeader,
    removeHeader,
  } as unknown as Response;

  const controller = new AuthGoogleController(
    config,
    { authenticate } as unknown as
      GoogleAuthenticationWorkflowService,
    { read, clear: clearChallenge } as unknown as
      GoogleChallengeCookieService,
    { set: setEnrollment, clear: clearEnrollment } as unknown as
      GoogleEnrollmentCookieService,
    { set: setRefresh } as unknown as RefreshCookieService,
    { revokeSession } as unknown as SessionRevocationService,
  );

  const run = (req: Request = request) =>
    controller.authenticate(BODY, req, response);

  return {
    controller,
    authenticate,
    read,
    setRefresh,
    setEnrollment,
    clearChallenge,
    clearEnrollment,
    revokeSession,
    getHeader,
    setHeader,
    removeHeader,
    request,
    response,
    run,
  };
}

describe('Google authentication HTTP controller', () => {
  it('returns only public authenticated session fields', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      status: 'AUTHENTICATED',
      userId: USER_ID,
      accessToken: SESSION.accessToken,
      tokenType: 'Bearer',
      expiresIn: 900,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(JSON.stringify(result)).not.toContain(
      SESSION.refreshToken,
    );

    expect(JSON.stringify(result)).not.toContain(SESSION_ID);
    expect(JSON.stringify(result)).not.toContain(BINDING);

    expect(f.read).toHaveBeenCalledExactlyOnceWith(f.request);

    expect(f.authenticate).toHaveBeenCalledExactlyOnceWith(
      BODY.credential,
      NONCE,
      BINDING,
    );

    expect(f.setRefresh).toHaveBeenCalledExactlyOnceWith(
      f.response,
      SESSION.refreshToken,
      new Date(SESSION.sessionExpiresAt),
    );

    expect(f.setEnrollment).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.clearChallenge).not.toHaveBeenCalled();
    expect(f.clearEnrollment).not.toHaveBeenCalled();
    expect(f.setHeader).not.toHaveBeenCalled();
    expect(f.removeHeader).not.toHaveBeenCalled();
  });


  it.each([
    null,
    'AB',
    'José Álvarez',
    'रोहित भोसले',
    '界'.repeat(100),
    '😀'.repeat(100),
  ])('returns the canonical enrollment name %#', async fullName => {
    const f = fixture();

    f.authenticate.mockResolvedValue({
      status: 'REGISTRATION_REQUIRED',
      enrollment: {
        ...ENROLLMENT,
        fullName,
      },
    });

    const result = await f.run();

    expect(result).toEqual({
      status: 'REGISTRATION_REQUIRED',
      token: TOKEN,
      expiresAt: ENROLLMENT.expiresAt,
      fullName,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(f.setEnrollment).toHaveBeenCalledExactlyOnceWith(
      f.response,
      ENROLLMENT_BINDING,
      TIMING,
    );

    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it('returns only public enrollment fields', async () => {
    const f = fixture();

    f.authenticate.mockResolvedValue(REGISTRATION_REQUIRED);

    const result = await f.run();

    expect(result).toEqual({
      status: 'REGISTRATION_REQUIRED',
      token: TOKEN,
      expiresAt: ENROLLMENT.expiresAt,
      fullName: ENROLLMENT.fullName,
    });

    expect(Object.isFrozen(result)).toBe(true);

    expect(JSON.stringify(result)).not.toContain(
      ENROLLMENT_BINDING,
    );

    expect(f.setEnrollment).toHaveBeenCalledExactlyOnceWith(
      f.response,
      ENROLLMENT_BINDING,
      TIMING,
    );

    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.clearChallenge).not.toHaveBeenCalled();
    expect(f.clearEnrollment).not.toHaveBeenCalled();
  });

  it('rejects disabled Google configuration before cookie access', async () => {
    const f = fixture(false);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.authenticate).not.toHaveBeenCalled();
    expect(f.getHeader).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    [],
    'unexpected',
    { nonce: NONCE },
    { redirect: 'unexpected' },
    Object.create({ inherited: true }),
    { [Symbol('unexpected')]: true },
    Object.defineProperty({}, 'hidden', { value: true }),
  ])('rejects malformed query %#', async query => {
    const f = fixture();

    const request = {
      ...f.request,
      query,
    } as unknown as Request;

    await expect(f.run(request)).rejects.toMatchObject({
      status: 400,
      message: 'Invalid authentication request.',
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.authenticate).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'Bearer synthetic-token',
    'Basic synthetic-token',
  ])('rejects authorization header %#', async authorization => {
    const f = fixture();

    const request = {
      ...f.request,
      headers: { authorization },
    } as unknown as Request;

    await expect(f.run(request)).rejects.toMatchObject({
      status: 400,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.authenticate).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    '',
    123,
    'invalid',
    NONCE,
    'A'.repeat(42) + 'B',
  ])('rejects invalid browser binding %#', async binding => {
    const f = fixture();

    f.read.mockReturnValue(binding);

    await expect(f.run()).rejects.toMatchObject({
      status: 401,
      message: INVALID,
    });

    expect(f.authenticate).not.toHaveBeenCalled();
    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.setEnrollment).not.toHaveBeenCalled();
    expect(f.clearChallenge).not.toHaveBeenCalled();
  });

  it('sanitizes unauthorized cookie errors', async () => {
    const f = fixture();

    f.read.mockImplementation(() => {
      throw new UnauthorizedException(BINDING);
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 401,
      message: INVALID,
    });

    expect(f.authenticate).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected cookie errors', async () => {
    const f = fixture();

    f.read.mockImplementation(() => {
      throw new Error(BINDING);
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.authenticate).not.toHaveBeenCalled();
  });

  it('snapshots cookies before workflow execution', async () => {
    const f = fixture();

    f.getHeader.mockImplementation(() => {
      expect(f.authenticate).not.toHaveBeenCalled();
      return undefined;
    });

    await f.run();

    expect(f.getHeader).toHaveBeenCalledTimes(1);
  });

  it('does not execute workflow if header inspection fails', async () => {
    const f = fixture();

    f.getHeader.mockImplementation(() => {
      throw new Error('private header error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.authenticate).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    [
      new UnauthorizedException('private credential'),
      401,
      INVALID,
    ],
    [
      new ConflictException('private account details'),
      409,
      'Unable to authenticate with this Google account.',
    ],
    [
      new Error('private database error'),
      503,
      UNAVAILABLE,
    ],
  ] as const)(
    'sanitizes workflow rejection %#',
    async (error, status, message) => {
      const f = fixture();

      f.authenticate.mockRejectedValue(error);

      await expect(f.run()).rejects.toMatchObject({
        status,
        message,
      });

      expect(f.setRefresh).not.toHaveBeenCalled();
      expect(f.setEnrollment).not.toHaveBeenCalled();
      expect(f.revokeSession).not.toHaveBeenCalled();
      expect(f.clearChallenge).not.toHaveBeenCalled();
      expect(f.setHeader).not.toHaveBeenCalled();
      expect(f.removeHeader).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    undefined,
    {},
    { status: 'UNKNOWN' },
    { status: 'AUTHENTICATED', session: null },
    { status: 'REGISTRATION_REQUIRED', enrollment: null },
  ])('rejects malformed workflow result %#', async result => {
    const f = fixture();

    f.authenticate.mockResolvedValue(result);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.setEnrollment).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    { userId: 'invalid' },
    { sessionId: 'invalid' },
  ])('does not revoke untrusted identifiers %#', async patch => {
    const f = fixture();

    f.authenticate.mockResolvedValue({
      status: 'AUTHENTICATED',
      session: { ...SESSION, ...patch },
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    { accessToken: '' },
    { accessToken: null },
    { tokenType: 'Basic' },
    { expiresIn: 0 },
    { expiresIn: -1 },
    { expiresIn: 1.5 },
    { expiresIn: Infinity },
    { refreshToken: '' },
    { refreshToken: null },
    { refreshToken: 'synthetic-refresh-token' },
    { refreshToken: 'A'.repeat(42) + 'B' },
    { refreshToken: 'A'.repeat(42) },
    { refreshToken: 'A'.repeat(44) },
    { refreshToken: SESSION.refreshToken + '=' },
    { refreshToken: SESSION.refreshToken + '\n' },
    { refreshToken: 123 },
    { sessionExpiresAt: 'invalid' },
    { sessionExpiresAt: '2027-01-10' },
    { sessionExpiresAt: null },
  ])('compensates malformed session result %#', async patch => {
    const f = fixture();

    f.authenticate.mockResolvedValue({
      status: 'AUTHENTICATED',
      session: { ...SESSION, ...patch },
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setRefresh).not.toHaveBeenCalled();

    expect(f.revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });

  it.each([
    { token: 'invalid' },
    { token: null },
    { browserBinding: 'invalid' },
    { browserBinding: TOKEN },
    { expiresAt: 'invalid' },
    { expiresAt: '2026-12-11' },
    { expiresAt: null },
    { fullName: undefined },
    { fullName: '' },
    { fullName: ' ' },
    { fullName: 'A' },
    { fullName: 'A'.repeat(101) },
    { fullName: '  Google Test User  ' },
    { fullName: 'Invalid\nName' },
    { fullName: 'Invalid\u0000Name' },
    { fullName: 123 },
    { fullName: true },
    { fullName: {} },
    { fullName: [] },
  ])('rejects malformed enrollment result %#', async patch => {
    const f = fixture();

    f.authenticate.mockResolvedValue({
      status: 'REGISTRATION_REQUIRED',
      enrollment: { ...ENROLLMENT, ...patch },
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setEnrollment).not.toHaveBeenCalled();
    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it('revokes only the new session after refresh cookie failure', async () => {
    const f = fixture();

    f.setRefresh.mockImplementation(() => {
      throw new Error(SESSION.refreshToken);
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.removeHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
    );

    expect(f.revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );

    expect(f.setEnrollment).not.toHaveBeenCalled();
    expect(f.clearChallenge).not.toHaveBeenCalled();
  });

  it('restores a copied cookie array before session compensation', async () => {
    const f = fixture();

    const existing = ['unrelated=first', 'another=second'];

    f.getHeader.mockReturnValue(existing);

    f.setRefresh.mockImplementation(() => {
      existing.push('partial=unexpected');
      throw new Error('private cookie error');
    });

    f.revokeSession.mockImplementation(async () => {
      expect(f.setHeader).toHaveBeenCalledExactlyOnceWith(
        'Set-Cookie',
        ['unrelated=first', 'another=second'],
      );

      return { kind: 'REVOKED' };
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });

  it('restores previous cookies after enrollment cookie failure', async () => {
    const f = fixture();

    f.authenticate.mockResolvedValue(REGISTRATION_REQUIRED);
    f.getHeader.mockReturnValue('unrelated=existing');

    f.setEnrollment.mockImplementation(() => {
      throw new Error(ENROLLMENT_BINDING);
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
      'unrelated=existing',
    );

    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.clearChallenge).not.toHaveBeenCalled();
    expect(f.clearEnrollment).not.toHaveBeenCalled();
  });

  it('removes partial enrollment cookie output without revoking sessions', async () => {
    const f = fixture();

    f.authenticate.mockResolvedValue(REGISTRATION_REQUIRED);

    f.setEnrollment.mockImplementation(() => {
      throw new Error('private cookie error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.removeHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
    );

    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it('attempts revocation even if cookie restoration fails', async () => {
    const f = fixture();

    f.setRefresh.mockImplementation(() => {
      throw new Error('private cookie error');
    });

    f.removeHeader.mockImplementation(() => {
      throw new Error('private restoration error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });

  it('sanitizes session compensation failures', async () => {
    const f = fixture();

    f.setRefresh.mockImplementation(() => {
      throw new Error('private cookie error');
    });

    f.revokeSession.mockRejectedValue(
      new Error('private session error'),
    );

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });
});
