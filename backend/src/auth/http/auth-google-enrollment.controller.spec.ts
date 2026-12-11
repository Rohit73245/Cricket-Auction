import 'reflect-metadata';

import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import type {
  GoogleEnrollmentWorkflowService,
} from '../workflow/google-enrollment-workflow.service.js';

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
  AuthGoogleEnrollmentController,
} from './auth-google-enrollment.controller.js';

const TOKEN = Buffer.alloc(32, 3).toString('base64url');
const BINDING = Buffer.alloc(32, 4).toString('base64url');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';

const BODY = Object.freeze({
  token: TOKEN,
  fullName: 'Synthetic User',
  username: 'synthetic_user',
});

const ACCOUNT = Object.freeze({
  id: USER_ID,
  fullName: BODY.fullName,
  username: BODY.username,
  email: 'synthetic@example.com',
  emailVerified: true,
  createdAt: '2026-12-11T12:00:00.000Z',
  updatedAt: '2026-12-11T12:00:00.000Z',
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

const RESULT = Object.freeze({
  account: ACCOUNT,
  session: SESSION,
});

const UNAVAILABLE =
  'Google authentication is temporarily unavailable.';

const INVALID =
  'Invalid or expired Google enrollment.';

const INVALID_REQUEST =
  'Invalid authentication request.';

function fixture(enabled = true) {
  const config = {
    google: enabled
      ? { clientId: 'synthetic-client-id' }
      : null,
  } as unknown as AuthConfig;

  const complete = vi.fn().mockResolvedValue(RESULT);
  const read = vi.fn().mockReturnValue(BINDING);
  const clear = vi.fn();
  const setRefresh = vi.fn();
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

  const controller = new AuthGoogleEnrollmentController(
    config,
    { complete } as unknown as
      GoogleEnrollmentWorkflowService,
    { read, clear } as unknown as
      GoogleEnrollmentCookieService,
    { set: setRefresh } as unknown as RefreshCookieService,
    { revokeSession } as unknown as SessionRevocationService,
  );

  const run = (req: Request = request) =>
    controller.complete(BODY, req, response);

  return {
    controller,
    complete,
    read,
    clear,
    setRefresh,
    revokeSession,
    getHeader,
    setHeader,
    removeHeader,
    request,
    response,
    run,
  };
}

describe('Google enrollment HTTP controller', () => {
  it('returns only the approved public account and session fields', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      status: 'AUTHENTICATED',
      account: ACCOUNT,
      userId: USER_ID,
      accessToken: SESSION.accessToken,
      tokenType: 'Bearer',
      expiresIn: 900,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.account)).toBe(true);

    const json = JSON.stringify(result);

    for (const secret of [
      TOKEN,
      BINDING,
      SESSION.refreshToken,
      SESSION_ID,
    ]) {
      expect(json).not.toContain(secret);
    }

    expect(f.read).toHaveBeenCalledExactlyOnceWith(
      f.request,
    );

    expect(f.complete).toHaveBeenCalledExactlyOnceWith(
      TOKEN,
      BINDING,
      BODY.fullName,
      BODY.username,
    );

    expect(f.setRefresh).toHaveBeenCalledExactlyOnceWith(
      f.response,
      SESSION.refreshToken,
      new Date(SESSION.sessionExpiresAt),
    );

    expect(f.clear).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.setHeader).not.toHaveBeenCalled();
    expect(f.removeHeader).not.toHaveBeenCalled();
  });

  it('preserves unverified email status', async () => {
    const f = fixture();

    f.complete.mockResolvedValue({
      ...RESULT,
      account: {
        ...ACCOUNT,
        emailVerified: false,
      },
    });

    const result = await f.run();

    expect(result.account.emailVerified).toBe(false);
    expect(f.setRefresh).toHaveBeenCalledTimes(1);
  });

  it('excludes unexpected internal account and session fields', async () => {
    const f = fixture();

    f.complete.mockResolvedValue({
      ...RESULT,
      account: {
        ...ACCOUNT,
        passwordHash: 'private-password-hash',
        usernameNormalized: 'private-normalized-name',
        verifiedGoogleSubject: 'private-google-subject',
        browserBinding: BINDING,
      },
      session: {
        ...SESSION,
        refreshTokenHash: 'private-refresh-hash',
      },
      internal: 'private-workflow-data',
    });

    const result = await f.run();

    expect(result.account).toEqual(ACCOUNT);

    expect(Object.keys(result.account).sort()).toEqual(
      Object.keys(ACCOUNT).sort(),
    );

    expect(JSON.stringify(result)).not.toContain('private-');
    expect(JSON.stringify(result)).not.toContain(BINDING);
  });

  it('rejects disabled Google configuration before cookie access', async () => {
    const f = fixture(false);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.getHeader).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    [],
    'unexpected',
    { token: TOKEN },
    { email: 'unexpected@example.com' },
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
      message: INVALID_REQUEST,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();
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
      message: INVALID_REQUEST,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.complete).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    '',
    123,
    'invalid',
    TOKEN,
    'A'.repeat(42) + 'B',
  ])('rejects invalid enrollment binding %#', async binding => {
    const f = fixture();

    f.read.mockReturnValue(binding);

    await expect(f.run()).rejects.toMatchObject({
      status: 401,
      message: INVALID,
    });

    expect(f.complete).not.toHaveBeenCalled();
    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.clear).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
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

    expect(f.complete).not.toHaveBeenCalled();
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

    expect(f.complete).not.toHaveBeenCalled();
  });

  it('snapshots cookies before enrollment completion', async () => {
    const f = fixture();

    f.getHeader.mockImplementation(() => {
      expect(f.complete).not.toHaveBeenCalled();
      return undefined;
    });

    await f.run();

    expect(f.getHeader).toHaveBeenCalledTimes(1);
  });

  it('does not complete enrollment if header inspection fails', async () => {
    const f = fixture();

    f.getHeader.mockImplementation(() => {
      throw new Error('private header error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.complete).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    [
      new BadRequestException('private input'),
      400,
      INVALID_REQUEST,
    ],
    [
      new UnauthorizedException(TOKEN),
      401,
      INVALID,
    ],
    [
      new ConflictException('private account details'),
      409,
      'Unable to create account with the supplied details.',
    ],
    [
      new Error('private database failure'),
      503,
      UNAVAILABLE,
    ],
  ] as const)(
    'sanitizes workflow rejection %#',
    async (error, status, message) => {
      const f = fixture();

      f.complete.mockRejectedValue(error);

      await expect(f.run()).rejects.toMatchObject({
        status,
        message,
      });

      expect(f.setRefresh).not.toHaveBeenCalled();
      expect(f.revokeSession).not.toHaveBeenCalled();
      expect(f.clear).not.toHaveBeenCalled();
      expect(f.setHeader).not.toHaveBeenCalled();
      expect(f.removeHeader).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    undefined,
    {},
    { account: null, session: SESSION },
    { account: ACCOUNT, session: null },
  ])('rejects malformed workflow result %#', async result => {
    const f = fixture();

    f.complete.mockResolvedValue(result);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    {
      account: { ...ACCOUNT, id: 'invalid' },
      session: SESSION,
    },
    {
      account: ACCOUNT,
      session: { ...SESSION, userId: 'invalid' },
    },
    {
      account: ACCOUNT,
      session: { ...SESSION, sessionId: 'invalid' },
    },
    {
      account: ACCOUNT,
      session: { ...SESSION, userId: OTHER_ID },
    },
  ])('never revokes an untrusted or mismatched session %#', async result => {
    const f = fixture();

    f.complete.mockResolvedValue(result);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setRefresh).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    { fullName: '' },
    { fullName: null },
    { username: '' },
    { username: null },
    { email: '' },
    { email: null },
    { emailVerified: 'true' },
    { emailVerified: null },
    { createdAt: 'invalid' },
    { createdAt: null },
    { updatedAt: '2026-12-11' },
    { updatedAt: null },
  ])('compensates malformed account response %#', async patch => {
    const f = fixture();

    f.complete.mockResolvedValue({
      ...RESULT,
      account: { ...ACCOUNT, ...patch },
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
  ])('compensates malformed session response %#', async patch => {
    const f = fixture();

    f.complete.mockResolvedValue({
      ...RESULT,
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

  it('revokes only the matching new session after cookie failure', async () => {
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

    expect(f.complete).toHaveBeenCalledTimes(1);
    expect(f.clear).not.toHaveBeenCalled();
  });

  it('restores an existing cookie header after failure', async () => {
    const f = fixture();

    f.getHeader.mockReturnValue('unrelated=existing');

    f.setRefresh.mockImplementation(() => {
      throw new Error('private cookie error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
      'unrelated=existing',
    );

    expect(f.revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });

  it('restores a copied cookie array before compensation', async () => {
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

  it('attempts compensation even if cookie restoration fails', async () => {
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

  it('sanitizes session compensation failure without retrying enrollment', async () => {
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

    expect(f.complete).toHaveBeenCalledTimes(1);
    expect(f.clear).not.toHaveBeenCalled();
  });
});
