import {
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedHttpLogoutController,
} from './coordinated-http-logout.controller.js';

import {
  CoordinatedHttpLogoutService,
} from './coordinated-http-logout.service.js';

import {
  requiresStrictAuthJson,
} from '../validation/auth-json-routes.middleware.js';

const { hashPresentedToken } = vi.hoisted(() => ({
  hashPresentedToken: vi.fn(),
}));

vi.mock('../session/refresh-token.service.js', () => ({
  RefreshTokenService: class {
    hashPresentedToken = hashPresentedToken;
  },
}));

const operationId = '10000000-0000-4000-8000-000000000001';
const otherId = '10000000-0000-4000-8000-000000000002';

const contextSlot = 'a'.repeat(64);
const operationSlot = 'b'.repeat(64);
const refreshSlot = 'c'.repeat(64);
const refreshHash = 'd'.repeat(64);

const credential = 'e'.repeat(43);

const context = {
  cookieSlot: contextSlot,
  credential: 'f'.repeat(43),
  expectedRevision: 4n,
};

const receipt = {
  operationId,
  contextRevision: 5n,
  ownedRefreshCookieSlot: refreshSlot,
};

const body = {
  contextSlot,
  contextRevision: '4',
  operationSlot,
  operationId,
  refreshSlot,
};

function fixture() {
  const operations = {};
  const outcomes = {};

  const cookies = {
    read: vi.fn().mockReturnValue(credential),
    clear: vi.fn(),
    set: vi.fn(),
  };

  const proofs = {
    context: vi.fn().mockReturnValue(context),
    operation: vi.fn(),
    refresh: vi.fn(),
  };

  const authentication = {
    verifyAccessIdentity: vi.fn(),
    verifyRestrictedLogoutIdentity: vi.fn(),
  };

  const revocations = {
    resolveExpiredLogout: vi.fn().mockResolvedValue(receipt),
    recoverReloadedRevokedLogout: vi.fn(),
    execute: vi.fn(),
  };

  const service = new CoordinatedHttpLogoutService(
    operations as never,
    outcomes as never,
    cookies as never,
    proofs as never,
    authentication as never,
    revocations as never,
  );

  const controller =
    new CoordinatedHttpLogoutController(service);

  const response = {
    clearCookie: vi.fn(),
    getHeader: vi.fn(),
    setHeader: vi.fn(),
    removeHeader: vi.fn(),
  };

  const request = {
    body: { ...body },
    query: {},
    headers: {},
    cookies: {},
  } as unknown as Request;

  const run = () =>
    controller.resolveExpired(
      request,
      response as unknown as Response,
    );

  return {
    service,
    controller,
    request,
    response,
    run,
    cookies,
    proofs,
    authentication,
    revocations,
  };
}

describe('restricted expired logout HTTP resolution', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    hashPresentedToken.mockReturnValue(refreshHash);
  });

  it('delegates exact cookie-bound evidence without authenticating the account', async () => {
    const f = fixture();

    await expect(f.run()).resolves.toEqual({
      operationId,
      contextRevision: '5',
    });

    expect(f.proofs.context)
      .toHaveBeenCalledExactlyOnceWith(
        f.request,
        contextSlot,
        '4',
      );

    expect(f.cookies.read)
      .toHaveBeenCalledExactlyOnceWith(
        f.request,
        'refresh',
        refreshSlot,
      );

    expect(hashPresentedToken)
      .toHaveBeenCalledExactlyOnceWith(credential);

    expect(f.revocations.resolveExpiredLogout)
      .toHaveBeenCalledExactlyOnceWith(
        context,
        operationId,
        operationSlot,
        refreshHash,
        refreshSlot,
      );

    expect(f.proofs.operation).not.toHaveBeenCalled();

    expect(f.authentication.verifyAccessIdentity)
      .not.toHaveBeenCalled();

    expect(f.authentication.verifyRestrictedLogoutIdentity)
      .not.toHaveBeenCalled();

    expect(f.revocations.execute).not.toHaveBeenCalled();

    expect(f.revocations.recoverReloadedRevokedLogout)
      .not.toHaveBeenCalled();

    expect(f.cookies.set).not.toHaveBeenCalled();
  });

  it('clears only the exact refresh cookie after committed resolution', async () => {
    const f = fixture();

    await f.run();

    expect(f.cookies.clear)
      .toHaveBeenCalledExactlyOnceWith(
        f.response,
        'refresh',
        refreshSlot,
      );

    expect(
      f.revocations.resolveExpiredLogout
        .mock.invocationCallOrder[0],
    ).toBeLessThan(
      f.cookies.clear.mock.invocationCallOrder[0],
    );
  });

  it('delegates absent refresh evidence only to the restricted service', async () => {
    const f = fixture();

    f.cookies.read.mockReturnValue(null);

    await expect(f.run()).resolves.toEqual({
      operationId,
      contextRevision: '5',
    });

    expect(hashPresentedToken).not.toHaveBeenCalled();

    expect(f.revocations.resolveExpiredLogout)
      .toHaveBeenCalledExactlyOnceWith(
        context,
        operationId,
        operationSlot,
        null,
        refreshSlot,
      );
  });

  it('preserves rejection of first-time resolution without refresh evidence', async () => {
    const f = fixture();

    f.cookies.read.mockReturnValue(null);

    f.revocations.resolveExpiredLogout
      .mockRejectedValue(new UnauthorizedException());

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.cookies.clear).not.toHaveBeenCalled();
  });

  it('rejects missing context credential before resolution', async () => {
    const f = fixture();

    f.proofs.context
      .mockImplementation(() => {
        throw new UnauthorizedException();
      });

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.cookies.read).not.toHaveBeenCalled();

    expect(f.revocations.resolveExpiredLogout)
      .not.toHaveBeenCalled();
  });

  it('preserves credential reader rejection', async () => {
    const f = fixture();

    f.cookies.read.mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(f.run())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.revocations.resolveExpiredLogout)
      .not.toHaveBeenCalled();
  });

  it('does not clear a cookie after transaction failure', async () => {
    const f = fixture();

    f.revocations.resolveExpiredLogout
      .mockRejectedValue(new ConflictException());

    await expect(f.run())
      .rejects.toBeInstanceOf(ConflictException);

    expect(f.cookies.clear).not.toHaveBeenCalled();
  });

  it.each([
    { ...receipt, operationId: otherId },
    { ...receipt, contextRevision: 4n },
    { ...receipt, contextRevision: 6n },
    { ...receipt, ownedRefreshCookieSlot: contextSlot },
  ])('rejects mismatched committed receipt %#', async (value) => {
    const f = fixture();

    f.revocations.resolveExpiredLogout
      .mockResolvedValue(value);

    await expect(f.run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.cookies.clear).not.toHaveBeenCalled();
  });

  it('restores an existing cookie header when cleanup fails', async () => {
    const f = fixture();

    const existing = ['unrelated=value; Path=/'];

    f.response.getHeader.mockReturnValue(existing);

    f.cookies.clear.mockImplementation(() => {
      throw new Error('cookie cleanup failure');
    });

    await expect(f.run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.response.setHeader)
      .toHaveBeenCalledWith('Set-Cookie', existing);
  });

  it('removes a partially written cookie header when no original exists', async () => {
    const f = fixture();

    f.cookies.clear.mockImplementation(() => {
      throw new Error('cookie cleanup failure');
    });

    await expect(f.run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.response.removeHeader)
      .toHaveBeenCalledWith('Set-Cookie');
  });

  it('does not execute a transaction if cookie response preparation fails', async () => {
    const f = fixture();

    f.response.getHeader.mockImplementation(() => {
      throw new Error('header failure');
    });

    await expect(f.run())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.revocations.resolveExpiredLogout)
      .not.toHaveBeenCalled();
  });

  it.each([
    { ...body, operationId: 'invalid' },
    { ...body, operationSlot: 'invalid' },
    { ...body, refreshSlot: 'invalid' },
    { ...body, operationSlot: contextSlot },
    { ...body, refreshSlot: contextSlot },
    { ...body, refreshSlot: operationSlot },
    { ...body, userId: otherId },
    { ...body, refreshHash },
    { ...body, recoveryCredential: credential },
    { ...body, contextRevision: 4 },
  ])('rejects malformed or additional body fields %#', async (value) => {
    const f = fixture();

    f.request.body = value;

    await expect(f.run())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.revocations.resolveExpiredLogout)
      .not.toHaveBeenCalled();
  });

  it('rejects unexpected query parameters', async () => {
    const f = fixture();

    f.request.query.unexpected = 'value';

    await expect(f.run())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.revocations.resolveExpiredLogout)
      .not.toHaveBeenCalled();
  });

  it('requires strict JSON for the dedicated POST route', () => {
    const route =
      '/api/v1/auth/coordinated/logout/resolve-expired';

    expect(requiresStrictAuthJson('POST', route))
      .toBe(true);

    expect(requiresStrictAuthJson('POST', route + '/'))
      .toBe(true);

    expect(requiresStrictAuthJson('GET', route))
      .toBe(false);
  });

  it('preserves strict JSON for the existing logout routes', () => {
    for (const suffix of [
      'prepare',
      'confirm',
      'execute',
      'recover-reloaded',
      'status',
      'acknowledge',
      'preparation-status',
      'cancel-preparation',
    ]) {
      expect(requiresStrictAuthJson(
        'POST',
        '/api/v1/auth/coordinated/logout/' + suffix,
      )).toBe(true);
    }
  });
});
