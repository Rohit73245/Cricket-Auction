import {
  BadRequestException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import { describe, expect, it, vi } from 'vitest';

import type {
  AuthOperationPersistenceService,
} from '../operation/auth-operation-persistence.service.js';

import type {
  AuthLogoutStatusService,
} from '../operation/auth-logout-status.service.js';

import type {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import type {
  AuthenticatedSessionService,
} from './authenticated-session.service.js';

import type {
  CoordinatedDurableLogoutService,
} from '../session/coordinated-durable-logout.service.js';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  CoordinatedHttpLogoutController,
} from './coordinated-http-logout.controller.js';

import {
  CoordinatedHttpLogoutService,
} from './coordinated-http-logout.service.js';

import {
  RefreshTokenService,
} from '../session/refresh-token.service.js';

import {
  requiresStrictAuthJson,
} from '../validation/auth-json-routes.middleware.js';

const operationId = '10000000-0000-4000-8000-000000000001';

const contextSlot = 'a'.repeat(64);
const operationSlot = 'b'.repeat(64);
const refreshSlot = 'c'.repeat(64);

const credentials: Record<string, string> = {
  context: Buffer.alloc(32, 1).toString('base64url'),
  operation: Buffer.alloc(32, 2).toString('base64url'),
  refresh: Buffer.alloc(32, 3).toString('base64url'),
};

const body = {
  contextSlot,
  operationSlot,
  operationId,
  refreshSlot,
  contextRevision: '4',
};

function fixture(missing?: string) {
  const read = vi.fn(
    (_request: unknown, kind: string, _slot: unknown) =>
      kind === missing
        ? null
        : credentials[kind] ?? null,
  );

  const clear = vi.fn();

  const cookies = {
    read,
    clear,
  } as unknown as CoordinatedCredentialCookieService;

  const proofs = new CoordinatedHttpCredentialService(cookies);

  const authentication = {
    verifyAccessIdentity: vi.fn(),
    verifyRestrictedLogoutIdentity: vi.fn(),
  };

  const recover = vi.fn(async () => ({
    operationId,
    contextRevision: 5n,
    ownedRefreshCookieSlot: refreshSlot,
  }));

  const revocations = {
    recoverReloadedRevokedLogout: recover,
    execute: vi.fn(),
  };

  const service = new CoordinatedHttpLogoutService(
    {} as AuthOperationPersistenceService,
    {} as AuthLogoutStatusService,
    cookies,
    proofs,
    authentication as unknown as AuthenticatedSessionService,
    revocations as unknown as CoordinatedDurableLogoutService,
  );

  const controller = new CoordinatedHttpLogoutController(service);

  const getHeader = vi.fn(
    (): string | number | string[] | undefined => undefined,
  );

  const setHeader = vi.fn();
  const removeHeader = vi.fn();

  const response = {
    getHeader,
    setHeader,
    removeHeader,
    clearCookie: vi.fn(),
  } as unknown as Response;

  const request = {
    body: { ...body },
    query: {},
    headers: {},
    cookies: {},
  } as Request;

  return {
    read,
    clear,
    recover,
    revocations,
    authentication,
    response,
    request,
    getHeader,
    setHeader,
    removeHeader,
    run: () => controller.recoverReloaded(request, response),
  };
}

describe('restricted reloaded logout HTTP recovery', () => {
  it('requires all three credentials and clears only the owned slot', async () => {
    const f = fixture();

    await expect(f.run()).resolves.toEqual({
      operationId,
      contextRevision: '5',
    });

    expect(f.read).toHaveBeenCalledWith(
      f.request,
      'context',
      contextSlot,
    );

    expect(f.read).toHaveBeenCalledWith(
      f.request,
      'operation',
      operationSlot,
    );

    expect(f.read).toHaveBeenCalledWith(
      f.request,
      'refresh',
      refreshSlot,
    );

    expect(f.recover).toHaveBeenCalledExactlyOnceWith(
      {
        context: {
          cookieSlot: contextSlot,
          credential: credentials.context,
          expectedRevision: 4n,
        },
        recoveryCookieSlot: operationSlot,
        recoveryCredential: credentials.operation,
        expectedKind: 'SESSION_LOGOUT',
      },
      operationId,
      new RefreshTokenService().hashPresentedToken(
        credentials.refresh,
      ),
      refreshSlot,
      expect.any(Date),
    );

    expect(f.clear).toHaveBeenCalledExactlyOnceWith(
      f.response,
      'refresh',
      refreshSlot,
    );

    expect(f.authentication.verifyAccessIdentity)
      .not.toHaveBeenCalled();

    expect(f.authentication.verifyRestrictedLogoutIdentity)
      .not.toHaveBeenCalled();

    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it.each(['context', 'operation', 'refresh'])(
    'rejects missing %s credential',
    async (kind) => {
      const f = fixture(kind);

      await expect(f.run())
        .rejects.toBeInstanceOf(UnauthorizedException);

      expect(f.recover).not.toHaveBeenCalled();
      expect(f.clear).not.toHaveBeenCalled();
    },
  );

  it('rejects an invalid refresh slot', async () => {
    const f = fixture();

    f.request.body.refreshSlot = 'invalid';

    await expect(f.run())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.recover).not.toHaveBeenCalled();
  });

  it('rejects client-supplied user identity', async () => {
    const f = fixture();

    f.request.body.userId = operationId;

    await expect(f.run())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.recover).not.toHaveBeenCalled();
  });

  it('rejects a missing operation identifier', async () => {
    const f = fixture();

    delete f.request.body.operationId;

    await expect(f.run())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.recover).not.toHaveBeenCalled();
  });

  it('rejects query parameters', async () => {
    const f = fixture();

    f.request.query = { unexpected: 'value' };

    await expect(f.run())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.recover).not.toHaveBeenCalled();
  });

  it.each([
    {
      operationId: '10000000-0000-4000-8000-000000000002',
      contextRevision: 5n,
      ownedRefreshCookieSlot: refreshSlot,
    },
    {
      operationId,
      contextRevision: 6n,
      ownedRefreshCookieSlot: refreshSlot,
    },
    {
      operationId,
      contextRevision: 5n,
      ownedRefreshCookieSlot: 'd'.repeat(64),
    },
  ])('rejects mismatched committed receipts', async (receipt) => {
    const f = fixture();

    f.recover.mockResolvedValueOnce(receipt);

    await expect(f.run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.clear).not.toHaveBeenCalled();
  });

  it('preserves backend authorization rejection', async () => {
    const f = fixture();

    f.recover.mockRejectedValueOnce(
      new UnauthorizedException(),
    );

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.clear).not.toHaveBeenCalled();
  });

  it('restores previous cookie headers after cleanup failure', async () => {
    const f = fixture();

    f.getHeader.mockReturnValueOnce(['existing=preserved']);

    f.clear.mockImplementationOnce(() => {
      throw new Error('Cookie response failure');
    });

    await expect(f.run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.setHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
      ['existing=preserved'],
    );
  });

  it('enables strict JSON for the new POST route', () => {
    const route =
      '/api/v1/auth/coordinated/logout/recover-reloaded';

    expect(requiresStrictAuthJson('POST', route)).toBe(true);
    expect(requiresStrictAuthJson('POST', `${route}/`)).toBe(true);
    expect(requiresStrictAuthJson('GET', route)).toBe(false);
  });
});
