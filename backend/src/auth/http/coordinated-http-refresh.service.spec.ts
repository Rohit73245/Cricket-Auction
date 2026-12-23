import {
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedHttpRefreshService,
} from './coordinated-http-refresh.service.js';

import {
  requiresStrictAuthJson,
} from '../validation/auth-json-routes.middleware.js';

function fixture() {
  const context = {
    cookieSlot: 'context-slot',
    credential: 'context-secret',
    expectedRevision: 7n,
  };

  const proof = {
    context,
    recoveryCookieSlot: 'operation-slot',
    recoveryCredential: 'operation-secret',
    expectedKind: 'SESSION_REFRESH',
  };

  const result = {
    userId: 'user-id',
    sessionId: 'session-id',
    accessToken: 'signed-access-token',
    tokenType: 'Bearer',
    expiresIn: 900,
    refreshToken: 'new-refresh-secret',
    refreshCookieSlot: 'new-refresh-slot',
    refreshGeneration: 3n,
    contextRevision: 8n,
    sessionCreatedAt: new Date().toISOString(),
    sessionExpiresAt: new Date(
      Date.now() + 30 * 86400000,
    ).toISOString(),
  };

  const workflow = {
    refresh: vi.fn().mockResolvedValue(result),
    restore: vi.fn().mockResolvedValue(result),
    restoreAcknowledgedLogin: vi.fn().mockResolvedValue(result),
  };

  const proofs = {
    operation: vi.fn().mockImplementation(
      (...args: unknown[]) => ({
        ...proof,
        expectedKind: args[4],
      }),
    ),
    refresh: vi.fn().mockReturnValue({
      credential: 'old-refresh-secret',
      cookieSlot: 'old-refresh-slot',
    }),
  };

  const cookies = {
    set: vi.fn(),
  };

  const request = {
    headers: {},
    cookies: {},
  };

  const response = {
    cookie: vi.fn(),
    getHeader: vi.fn().mockReturnValue(undefined),
    setHeader: vi.fn(),
    removeHeader: vi.fn(),
  };

  type Args = ConstructorParameters<
    typeof CoordinatedHttpRefreshService
  >;

  const service = new CoordinatedHttpRefreshService(
    workflow as unknown as Args[0],
    proofs as unknown as Args[1],
    cookies as unknown as Args[2],
  );

  type Req = Parameters<
    CoordinatedHttpRefreshService['refresh']
  >[0];

  type Res = Parameters<
    CoordinatedHttpRefreshService['refresh']
  >[1];

  function refresh(evidence: unknown = 'signed-evidence') {
    return service.refresh(
      request as Req,
      response as unknown as Res,
      'context-slot',
      '7',
      'operation-slot',
      'old-refresh-slot',
      evidence,
    );
  }

  function restore() {
    return service.restore(
      request as Req,
      response as unknown as Res,
      'context-slot',
      '7',
      'operation-slot',
      'old-refresh-slot',
    );
  }

  return {
    workflow,
    proofs,
    cookies,
    request,
    response,
    result,
    context,
    refresh,
    restore,
    service,
  };
}

describe('Coordinated HTTP refresh and restoration', () => {
  it('uses dedicated signed refresh evidence', async () => {
    const f = fixture();
    const result = await f.refresh();

    expect(f.proofs.operation).toHaveBeenCalledWith(
      f.request,
      'context-slot',
      '7',
      'operation-slot',
      'SESSION_REFRESH',
    );

    expect(f.workflow.refresh).toHaveBeenCalledWith(
      'old-refresh-secret',
      'old-refresh-slot',
      expect.objectContaining({
        expectedKind: 'SESSION_REFRESH',
      }),
      'signed-evidence',
    );

    expect(f.workflow.restore).not.toHaveBeenCalled();
    expect(result.contextRevision).toBe('8');
    expect(result.refreshGeneration).toBe('3');
  });

  it('uses dedicated restoration without signed evidence', async () => {
    const f = fixture();
    await f.restore();

    expect(f.workflow.restore).toHaveBeenCalledWith(
      'old-refresh-secret',
      'old-refresh-slot',
      expect.objectContaining({
        expectedKind: 'SESSION_RESTORE',
      }),
    );

    expect(f.workflow.refresh).not.toHaveBeenCalled();
  });

  it.each([null, '', 123, {}, []])(
    'rejects invalid signed evidence %j',
    async evidence => {
      const f = fixture();

      await expect(f.refresh(evidence))
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(f.proofs.operation).not.toHaveBeenCalled();
      expect(f.workflow.refresh).not.toHaveBeenCalled();
      expect(f.workflow.restore).not.toHaveBeenCalled();
    },
  );

  describe.each(['refresh', 'restore'] as const)(
    '%s delivery',
    mode => {
      it('delivers only public fields and two cookies', async () => {
        const f = fixture();
        const result = await f[mode]();

        expect(result).not.toHaveProperty('refreshToken');
        expect(result.sessionExpiresAt)
          .toBe(f.result.sessionExpiresAt);

        expect(JSON.stringify(result))
          .not.toContain('new-refresh-secret');

        expect(f.cookies.set).toHaveBeenCalledTimes(2);

        expect(f.cookies.set).toHaveBeenNthCalledWith(
          1,
          f.response,
          'refresh',
          'new-refresh-slot',
          'new-refresh-secret',
          new Date(f.result.sessionExpiresAt),
        );

        expect(f.cookies.set).toHaveBeenNthCalledWith(
          2,
          f.response,
          'context',
          'context-slot',
          'context-secret',
          new Date(f.result.sessionExpiresAt),
        );
      });

      it('rejects missing operation credentials', async () => {
        const f = fixture();

        f.proofs.operation.mockImplementation(() => {
          throw new UnauthorizedException();
        });

        await expect(f[mode]())
          .rejects.toBeInstanceOf(UnauthorizedException);

        expect(f.proofs.refresh).not.toHaveBeenCalled();
        expect(f.workflow[mode]).not.toHaveBeenCalled();
        expect(f.cookies.set).not.toHaveBeenCalled();
      });

      it('rejects missing refresh credentials', async () => {
        const f = fixture();

        f.proofs.refresh.mockImplementation(() => {
          throw new UnauthorizedException();
        });

        await expect(f[mode]())
          .rejects.toBeInstanceOf(UnauthorizedException);

        expect(f.workflow[mode]).not.toHaveBeenCalled();
        expect(f.cookies.set).not.toHaveBeenCalled();
      });

      it('preserves conflicts without issuing cookies', async () => {
        const f = fixture();

        f.workflow[mode].mockRejectedValue(
          new ConflictException(),
        );

        await expect(f[mode]())
          .rejects.toBeInstanceOf(ConflictException);

        expect(f.cookies.set).not.toHaveBeenCalled();
      });

      it('rejects replay without issuing credentials', async () => {
        const f = fixture();

        f.workflow[mode].mockRejectedValue(
          new UnauthorizedException(),
        );

        await expect(f[mode]())
          .rejects.toBeInstanceOf(UnauthorizedException);

        expect(f.cookies.set).not.toHaveBeenCalled();
      });

      it('preserves recovery after partial cookie delivery', async () => {
        const f = fixture();

        f.cookies.set
          .mockImplementationOnce(() => undefined)
          .mockImplementationOnce(() => {
            throw new Error('synthetic delivery failure');
          });

        await expect(f[mode]()).rejects.toMatchObject({
          status: 503,
        });

        expect(f.workflow[mode]).toHaveBeenCalledTimes(1);

        expect(f.response.removeHeader)
          .toHaveBeenCalledWith('Set-Cookie');
      });
    },
  );

  it.each(['refresh', 'restore'])(
    'requires strict JSON for %s',
    mode => {
      const path = `/api/v1/auth/coordinated/session/${mode}`;

      expect(requiresStrictAuthJson('POST', path)).toBe(true);

      expect(requiresStrictAuthJson(
        'POST', path.toUpperCase() + '/',
      )).toBe(true);

      expect(requiresStrictAuthJson('GET', path)).toBe(false);

      expect(requiresStrictAuthJson(
        'POST', path + '/extra',
      )).toBe(false);
    },
  );
});


describe('Acknowledged login HTTP restoration', () => {
  const identity = Object.freeze({
    operationId: '18000000-0000-4000-8000-000000000001',
    userId: '18000000-0000-4000-8000-000000000002',
    sessionId: '18000000-0000-4000-8000-000000000003',
  });

  type Method =
    CoordinatedHttpRefreshService['restoreAcknowledgedLogin'];

  function execute(
    f: ReturnType<typeof fixture>,
    predecessor = identity,
  ) {
    return f.service.restoreAcknowledgedLogin(
      f.request as Parameters<Method>[0],
      f.response as unknown as Parameters<Method>[1],
      'context-slot',
      '7',
      'operation-slot',
      'old-refresh-slot',
      predecessor,
    );
  }

  it('binds exact credentials and predecessor identities', async () => {
    const f = fixture();

    const result = await execute(f);

    expect(f.proofs.operation).toHaveBeenCalledWith(
      f.request,
      'context-slot',
      '7',
      'operation-slot',
      'SESSION_RESTORE',
    );

    expect(f.proofs.refresh).toHaveBeenCalledWith(
      f.request,
      'old-refresh-slot',
    );

    expect(f.workflow.restoreAcknowledgedLogin)
      .toHaveBeenCalledWith(
        'old-refresh-secret',
        'old-refresh-slot',
        expect.objectContaining({
          expectedKind: 'SESSION_RESTORE',
        }),
        identity,
      );

    expect(result).not.toHaveProperty('refreshToken');
    expect(JSON.stringify(result))
      .not.toContain('new-refresh-secret');

    expect(f.cookies.set).toHaveBeenCalledTimes(2);
    expect(f.workflow.restore).not.toHaveBeenCalled();
    expect(f.workflow.refresh).not.toHaveBeenCalled();
  });

  it.each([
    'operationId', 'userId', 'sessionId',
  ] as const)('rejects malformed predecessor %s', async field => {
    const f = fixture();

    await expect(execute(f, {
      ...identity,
      [field]: 'invalid',
    })).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.proofs.refresh).not.toHaveBeenCalled();

    expect(f.workflow.restoreAcknowledgedLogin)
      .not.toHaveBeenCalled();

    expect(f.cookies.set).not.toHaveBeenCalled();
  });

  it.each([
    'operation', 'refresh',
  ] as const)('rejects missing %s credentials', async field => {
    const f = fixture();

    f.proofs[field].mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(execute(f))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.workflow.restoreAcknowledgedLogin)
      .not.toHaveBeenCalled();

    expect(f.cookies.set).not.toHaveBeenCalled();
  });

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
  ])('does not deliver cookies after rejection', async error => {
    const f = fixture();

    f.workflow.restoreAcknowledgedLogin
      .mockRejectedValue(error);

    await expect(execute(f)).rejects.toBe(error);

    expect(f.cookies.set).not.toHaveBeenCalled();
    expect(f.workflow.restore).not.toHaveBeenCalled();
    expect(f.workflow.refresh).not.toHaveBeenCalled();
  });

  it('preserves recovery after partial cookie delivery', async () => {
    const f = fixture();

    f.cookies.set
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error('synthetic delivery failure');
      });

    await expect(execute(f)).rejects.toMatchObject({
      status: 503,
    });

    expect(f.workflow.restoreAcknowledgedLogin)
      .toHaveBeenCalledTimes(1);

    expect(f.response.removeHeader)
      .toHaveBeenCalledWith('Set-Cookie');
  });
});
