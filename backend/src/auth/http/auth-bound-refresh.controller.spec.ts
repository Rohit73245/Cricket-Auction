import {
  ConflictException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  AuthRefreshController,
} from './auth-refresh.controller.js';

import {
  RefreshWorkflowService,
} from '../workflow/refresh-workflow.service.js';

import {
  RefreshCookieService,
} from '../cookies/refresh-cookie.service.js';

import {
  SessionRevocationService,
} from '../session/session-revocation.service.js';

const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const SESSION_ID =
  '22222222-2222-4222-8222-222222222222';

const OLD_TOKEN =
  Buffer.alloc(32, 1).toString('base64url');

const NEW_TOKEN =
  Buffer.alloc(32, 2).toString('base64url');

const SIGNED_EVIDENCE = 'synthetic.signed.evidence';

const RESULT = Object.freeze({
  userId: USER_ID,
  sessionId: SESSION_ID,
  accessToken: 'synthetic.access.token',
  tokenType: 'Bearer' as const,
  expiresIn: 900,
  refreshToken: NEW_TOKEN,
  sessionCreatedAt: '2026-12-01T00:00:00.000Z',
  sessionExpiresAt: '2026-12-31T00:00:00.000Z',
});

const UNAVAILABLE =
  'Authentication temporarily unavailable. Please try again.';

function fixture() {
  const events: string[] = [];

  const request = {
    body: undefined,
    query: {},
    headers: {
      authorization: `Bearer ${SIGNED_EVIDENCE}`,
    },
    rawHeaders: [
      'Authorization',
      `Bearer ${SIGNED_EVIDENCE}`,
    ],
    cookies: {},
  } as unknown as Request;

  const unboundRefresh = vi.fn();

  const refresh = vi.fn(async (
    _token: unknown,
    _evidence: unknown,
  ) => {
    events.push('rotation');
    return RESULT;
  });

  const read = vi.fn(
    (_request: unknown): string | null => OLD_TOKEN,
  );

  const set = vi.fn(
    (
      _response: unknown,
      _token: string,
      _expiry: Date,
    ) => {
      events.push('cookie');
    },
  );

  const revokeSession = vi.fn(
    async (_user: string, _session: string) => {
      events.push('revoke');
    },
  );

  const revokeAllSessions = vi.fn();

  const getHeader = vi.fn(
    (_name: string):
      string | number | string[] | undefined => {
      events.push('snapshot');
      return undefined;
    },
  );

  const setHeader = vi.fn(
    (
      _name: string,
      _value: string | number | string[],
    ) => {},
  );

  const removeHeader = vi.fn(
    (_name: string) => {},
  );

  const response = {
    getHeader,
    setHeader,
    removeHeader,
  } as unknown as Response;

  const controller = new AuthRefreshController(
    {
      refresh: unboundRefresh,
      refreshBound: refresh,
    } as unknown as RefreshWorkflowService,
    { read, set } as unknown as RefreshCookieService,
    {
      revokeSession,
      revokeAllSessions,
    } as unknown as SessionRevocationService,
  );

  return {
    controller,
    request,
    response,
    refresh,
    unboundRefresh,
    read,
    set,
    revokeSession,
    revokeAllSessions,
    getHeader,
    setHeader,
    removeHeader,
    events,
    execute: () => controller.refresh(request, response),
  };
}

describe('AuthRefreshController bound refresh', () => {
  it('returns only approved public credentials', async () => {
    const f = fixture();

    const result = await f.execute();

    expect(result).toEqual({
      userId: USER_ID,
      accessToken: RESULT.accessToken,
      tokenType: 'Bearer',
      expiresIn: 900,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.keys(result)).toHaveLength(4);
    expect(JSON.stringify(result)).not.toContain(NEW_TOKEN);
    expect(JSON.stringify(result)).not.toContain(SESSION_ID);
  });

  it('passes cookie and signed evidence to bound workflow only', async () => {
    const f = fixture();

    await f.execute();

    expect(f.read).toHaveBeenCalledExactlyOnceWith(
      f.request,
    );

    expect(f.refresh).toHaveBeenCalledExactlyOnceWith(
      OLD_TOKEN,
      SIGNED_EVIDENCE,
    );

    expect(f.unboundRefresh).not.toHaveBeenCalled();
  });

  it('sets the rotated cookie with unchanged absolute expiry', async () => {
    const f = fixture();

    await f.execute();

    expect(f.set).toHaveBeenCalledExactlyOnceWith(
      f.response,
      NEW_TOKEN,
      new Date(RESULT.sessionExpiresAt),
    );

    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('snapshots headers before rotation and cookie issuance', async () => {
    const f = fixture();

    await f.execute();

    expect(f.events).toEqual([
      'snapshot',
      'rotation',
      'cookie',
    ]);
  });

  it.each([
    null,
    [],
    '',
    0,
    true,
    { refreshToken: OLD_TOKEN },
    { unexpected: true },
    { accessToken: 'unexpected' },
    Object.create({ inherited: true }),
  ])('rejects invalid body %#', async body => {
    const f = fixture();

    f.request.body = body;

    await expect(f.execute()).rejects.toMatchObject({
      status: 400,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.refresh).not.toHaveBeenCalled();
    expect(f.set).not.toHaveBeenCalled();
  });

  it.each([
    { 'content-length': '2' },
    { 'content-length': '100' },
    { 'transfer-encoding': 'chunked' },
  ])('rejects prohibited headers %#', async headers => {
    const f = fixture();

    Object.assign(f.request.headers, headers);

    await expect(f.execute()).rejects.toMatchObject({
      status: 400,
    });

    expect(f.refresh).not.toHaveBeenCalled();
  });

  it.each([
    'Bearer unexpected',
    '',
  ])('rejects malformed refresh authorization %#', async authorization => {
    const f = fixture();

    f.request.headers.authorization = authorization;
    f.request.rawHeaders = ['Authorization', authorization];

    await expect(f.execute()).rejects.toMatchObject({
      status: 401,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.refresh).not.toHaveBeenCalled();
    expect(f.set).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('rejects query credentials', async () => {
    const f = fixture();

    Object.assign(f.request.query, {
      refreshToken: OLD_TOKEN,
    });

    await expect(f.execute()).rejects.toMatchObject({
      status: 400,
    });

    expect(f.refresh).not.toHaveBeenCalled();
  });

  it('accepts an empty request with content-length zero', async () => {
    const f = fixture();

    f.request.headers['content-length'] = '0';
    f.request.body = {};

    await expect(f.execute()).resolves.toMatchObject({
      userId: USER_ID,
    });
  });

  it('rejects a missing refresh cookie', async () => {
    const f = fixture();

    f.read.mockReturnValueOnce(null);

    await expect(f.execute()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(f.refresh).not.toHaveBeenCalled();
  });

  it('sanitizes malformed cookie errors', async () => {
    const f = fixture();

    f.read.mockImplementationOnce(() => {
      throw new UnauthorizedException('private detail');
    });

    await expect(f.execute()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(f.refresh).not.toHaveBeenCalled();
  });

  it('sanitizes unexpected cookie reader failures', async () => {
    const f = fixture();

    f.read.mockImplementationOnce(() => {
      throw new Error('private detail');
    });

    await expect(f.execute()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.refresh).not.toHaveBeenCalled();
  });

  it('does not rotate if header inspection fails', async () => {
    const f = fixture();

    f.getHeader.mockImplementationOnce(() => {
      throw new Error('private header failure');
    });

    await expect(f.execute()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.refresh).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
    new HttpException('Rate limited', 429),
    new ServiceUnavailableException(),
  ])('preserves workflow error %# without issuing cookies', async error => {
    const f = fixture();

    f.refresh.mockRejectedValueOnce(error);

    await expect(f.execute()).rejects.toBe(error);

    expect(f.set).not.toHaveBeenCalled();
    expect(f.unboundRefresh).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.removeHeader).not.toHaveBeenCalled();
    expect(f.setHeader).not.toHaveBeenCalled();
  });

  it('removes partially issued cookie and revokes affected session', async () => {
    const f = fixture();

    f.set.mockImplementationOnce(() => {
      throw new Error('private cookie failure');
    });

    await expect(f.execute()).rejects.toMatchObject({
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

    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('preserves an unrelated existing cookie', async () => {
    const f = fixture();

    f.getHeader.mockReturnValueOnce('unrelated=value');

    f.set.mockImplementationOnce(() => {
      throw new Error('cookie failure');
    });

    await expect(f.execute()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.setHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
      'unrelated=value',
    );
  });

  it('copies existing cookie arrays before partial mutation', async () => {
    const f = fixture();

    const existing = ['unrelated=value', 'other=value'];

    f.getHeader.mockReturnValueOnce(existing);

    f.set.mockImplementationOnce(() => {
      existing.push('partial=credential');
      throw new Error('cookie failure');
    });

    await expect(f.execute()).rejects.toMatchObject({
      status: 503,
    });

    expect(f.setHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
      ['unrelated=value', 'other=value'],
    );
  });

  it('still revokes when header restoration fails', async () => {
    const f = fixture();

    f.set.mockImplementationOnce(() => {
      throw new Error('cookie failure');
    });

    f.removeHeader.mockImplementationOnce(() => {
      throw new Error('header failure');
    });

    await expect(f.execute()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revokeSession).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      SESSION_ID,
    );
  });

  it('sanitizes failed compensating revocation', async () => {
    const f = fixture();

    f.set.mockImplementationOnce(() => {
      throw new Error('cookie failure');
    });

    f.revokeSession.mockRejectedValueOnce(
      new Error('private database failure'),
    );

    await expect(f.execute()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.revokeSession).toHaveBeenCalledTimes(1);
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('never falls back to unbound refresh after binding rejection', async () => {
    const f = fixture();

    f.refresh.mockRejectedValueOnce(
      new UnauthorizedException(
        'Invalid authentication credentials.',
      ),
    );

    await expect(f.execute()).rejects.toMatchObject({
      status: 401,
      message: 'Invalid authentication credentials.',
    });

    expect(f.refresh).toHaveBeenCalledExactlyOnceWith(
      OLD_TOKEN,
      SIGNED_EVIDENCE,
    );

    expect(f.unboundRefresh).not.toHaveBeenCalled();
    expect(f.set).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
    expect(f.revokeAllSessions).not.toHaveBeenCalled();
    expect(f.setHeader).not.toHaveBeenCalled();
    expect(f.removeHeader).not.toHaveBeenCalled();
  });

  it('rejects duplicate evidence before reading cookies', async () => {
    const f = fixture();

    f.request.rawHeaders.push(
      'Authorization',
      `Bearer ${SIGNED_EVIDENCE}`,
    );

    await expect(f.execute()).rejects.toMatchObject({
      status: 401,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.refresh).not.toHaveBeenCalled();
    expect(f.unboundRefresh).not.toHaveBeenCalled();
    expect(f.getHeader).not.toHaveBeenCalled();
    expect(f.set).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });

  it('rejects inconsistent evidence without rotation', async () => {
    const f = fixture();

    f.request.headers.authorization =
      'Bearer different.signed.evidence';

    await expect(f.execute()).rejects.toMatchObject({
      status: 401,
    });

    expect(f.read).not.toHaveBeenCalled();
    expect(f.refresh).not.toHaveBeenCalled();
    expect(f.unboundRefresh).not.toHaveBeenCalled();
    expect(f.set).not.toHaveBeenCalled();
    expect(f.revokeSession).not.toHaveBeenCalled();
  });
});
