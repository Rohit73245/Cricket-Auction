import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Request, Response } from 'express';

import { RefreshTokenService } from '../session/refresh-token.service.js';

import { CoordinatedHttpLogoutService } from './coordinated-http-logout.service.js';

describe('CoordinatedHttpLogoutService', () => {
  const operations = {
    prepareDurable: vi.fn(),
    confirmCredential: vi.fn(),
    durablePreparationStatus: vi.fn(),
    cancelDurablePreparation: vi.fn(),
  };

  const outcomes = {
    status: vi.fn(),
    acknowledge: vi.fn(),
  };

  const cookies = {
    set: vi.fn(),
    clear: vi.fn(),
  };

  const proofs = {
    context: vi.fn(),
    operation: vi.fn(),
    refresh: vi.fn(),
  };

  const authentication = {
    verifyAccessIdentity: vi.fn(),
    verifyRestrictedLogoutIdentity: vi.fn(),
  };

  const revocations = {
    execute: vi.fn(),
  };

  const service = new CoordinatedHttpLogoutService(
    operations as unknown as ConstructorParameters<
      typeof CoordinatedHttpLogoutService
    >[0],
    outcomes as unknown as ConstructorParameters<
      typeof CoordinatedHttpLogoutService
    >[1],
    cookies as unknown as ConstructorParameters<
      typeof CoordinatedHttpLogoutService
    >[2],
    proofs as unknown as ConstructorParameters<
      typeof CoordinatedHttpLogoutService
    >[3],
    authentication as unknown as ConstructorParameters<
      typeof CoordinatedHttpLogoutService
    >[4],
    revocations as unknown as ConstructorParameters<
      typeof CoordinatedHttpLogoutService
    >[5],
  );

  const request = {} as Request;
  const response = {
    getHeader: vi.fn(),
    setHeader: vi.fn(),
    removeHeader: vi.fn(),
  } as unknown as Response;

  const contextSlot = 'a'.repeat(64);
  const operationSlot = 'b'.repeat(64);

  const requestId = '11111111-1111-4111-8111-111111111111';

  const operationId = '22222222-2222-4222-8222-222222222222';

  const expiresAt = new Date('2027-01-01T00:00:00.000Z');
  const acknowledgedAt = new Date('2026-12-19T00:00:00.000Z');

  const context = Object.freeze({
    cookieSlot: contextSlot,
    credential: 'context-secret',
    expectedRevision: 7n,
  });

  const proof = Object.freeze({
    context,
    recoveryCookieSlot: operationSlot,
    recoveryCredential: 'operation-secret',
    expectedKind: 'SESSION_LOGOUT',
  });

  beforeEach(() => {
    vi.resetAllMocks();

    proofs.context.mockReturnValue(context);
    proofs.operation.mockReturnValue(proof);

    operations.prepareDurable.mockResolvedValue({
      id: operationId,
      kind: 'SESSION_LOGOUT',
      recoveryCookieSlot: operationSlot,
      recoveryCredential: 'operation-secret',
      expiresAt,
    });

    operations.confirmCredential.mockResolvedValue({
      id: operationId,
      confirmed: true,
    });
  });

  function prepare(id: unknown = requestId) {
    return service.prepare(request, response, contextSlot, '7', id);
  }

  function status() {
    return service.status(request, contextSlot, '7', operationSlot);
  }

  function acknowledge() {
    return service.acknowledge(request, contextSlot, '7', operationSlot);
  }

  it('prepares only durable logout and returns public metadata', async () => {
    const result = await prepare();

    expect(proofs.context).toHaveBeenCalledExactlyOnceWith(
      request,
      contextSlot,
      '7',
    );

    expect(operations.prepareDurable).toHaveBeenCalledExactlyOnceWith(
      context,
      'SESSION_LOGOUT',
      requestId,
    );

    expect(cookies.set).toHaveBeenCalledExactlyOnceWith(
      response,
      'operation',
      operationSlot,
      'operation-secret',
      expiresAt,
    );

    expect(result).toEqual({
      requestId,
      operationId,
      kind: 'SESSION_LOGOUT',
      operationSlot,
      expiresAt: expiresAt.toISOString(),
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it.each([
    undefined,
    null,
    '',
    'invalid',
    123,
    {},
    '11111111-1111-1111-8111-111111111111',
    'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
  ])('rejects invalid preparation identifier %#', async (id) => {
    await expect(
      service.prepare(request, response, contextSlot, '7', id),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(proofs.context).not.toHaveBeenCalled();
    expect(operations.prepareDurable).not.toHaveBeenCalled();
    expect(cookies.set).not.toHaveBeenCalled();
  });

  it('does not issue cookies when preparation fails', async () => {
    operations.prepareDurable.mockRejectedValue(new ConflictException());

    await expect(prepare()).rejects.toBeInstanceOf(ConflictException);

    expect(cookies.set).not.toHaveBeenCalled();
  });

  it('does not prepare without valid context proof', async () => {
    proofs.context.mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(prepare()).rejects.toBeInstanceOf(UnauthorizedException);

    expect(operations.prepareDurable).not.toHaveBeenCalled();
    expect(cookies.set).not.toHaveBeenCalled();
  });

  it('confirms only the exact logout operation', async () => {
    const result = await service.confirm(
      request,
      contextSlot,
      '7',
      operationSlot,
    );

    expect(proofs.operation).toHaveBeenCalledExactlyOnceWith(
      request,
      contextSlot,
      '7',
      operationSlot,
      'SESSION_LOGOUT',
    );

    expect(operations.confirmCredential).toHaveBeenCalledExactlyOnceWith(
      context,
      operationSlot,
      'operation-secret',
      'SESSION_LOGOUT',
    );

    expect(result).toEqual({
      operationId,
      confirmed: true,
    });

    expect(cookies.set).not.toHaveBeenCalled();
  });

  it.each([
    ['PENDING', 7n],
    ['LOGOUT_COMMITTED', 8n],
  ])('serializes %s without credentials', async (outcome, revision) => {
    outcomes.status.mockResolvedValue({
      operationId,
      outcome,
      originalRevision: 7n,
      contextRevision: revision,
    });

    const result = await status();

    expect(outcomes.status).toHaveBeenCalledExactlyOnceWith(proof);

    expect(result).toEqual({
      operationId,
      outcome,
      originalRevision: '7',
      contextRevision: revision.toString(),
    });

    expect(JSON.stringify(result)).not.toContain('secret');
    expect(cookies.set).not.toHaveBeenCalled();
    expect(cookies.clear).not.toHaveBeenCalled();
  });

  it('preserves original revision for acknowledgement', async () => {
    outcomes.acknowledge.mockResolvedValue({
      operationId,
      outcome: 'LOGOUT_ACKNOWLEDGED',
      originalRevision: 7n,
      contextRevision: 8n,
      acknowledgedAt,
    });

    const first = await acknowledge();
    const second = await acknowledge();

    expect(first).toEqual(second);

    expect(first).toEqual({
      operationId,
      outcome: 'LOGOUT_ACKNOWLEDGED',
      originalRevision: '7',
      contextRevision: '8',
      acknowledgedAt: acknowledgedAt.toISOString(),
    });

    expect(outcomes.acknowledge.mock.calls).toEqual([[proof], [proof]]);

    expect(cookies.set).not.toHaveBeenCalled();
    expect(cookies.clear).not.toHaveBeenCalled();
  });

  it('propagates status conflict without claiming success', async () => {
    outcomes.status.mockRejectedValue(new ConflictException());

    await expect(status()).rejects.toBeInstanceOf(ConflictException);

    expect(cookies.clear).not.toHaveBeenCalled();
  });

  it('propagates acknowledgement failure without clearing cookies', async () => {
    outcomes.acknowledge.mockRejectedValue(new ConflictException());

    await expect(acknowledge()).rejects.toBeInstanceOf(ConflictException);

    expect(cookies.clear).not.toHaveBeenCalled();
  });

  it('rejects missing operation proof before outcome access', async () => {
    proofs.operation.mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(status()).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(acknowledge()).rejects.toBeInstanceOf(UnauthorizedException);

    expect(outcomes.status).not.toHaveBeenCalled();
    expect(outcomes.acknowledge).not.toHaveBeenCalled();
  });

  describe('Durable logout execution', () => {
    const identity = {
      userId: '33333333-3333-4333-8333-333333333333',
      sessionId: '44444444-4444-4444-8444-444444444444',
    };

    function execute() {
      return service.execute(
        request,
        response,
        contextSlot,
        '7',
        operationSlot,
        'c'.repeat(64),
      );
    }

    beforeEach(() => {
      authentication.verifyAccessIdentity.mockResolvedValue(identity);
      revocations.execute.mockResolvedValue({
        operationId,
        contextRevision: 8n,
        ownedRefreshCookieSlot: 'd'.repeat(64),
      });
    });

    it('executes only the signed session identity', async () => {
      const result = await execute();

      expect(revocations.execute).toHaveBeenCalledExactlyOnceWith(
        identity,
        proof,
        { kind: 'VERIFIED_ACCESS' },
        expect.any(Date),
      );

      expect(result).toEqual({
        operationId,
        contextRevision: '8',
      });

      expect(proofs.refresh).not.toHaveBeenCalled();
      expect(cookies.clear).toHaveBeenCalledExactlyOnceWith(
        response,
        'refresh',
        'd'.repeat(64),
      );
      expect(cookies.set).not.toHaveBeenCalled();
    });

    it('does not revoke without valid operation proof', async () => {
      proofs.operation.mockImplementation(() => {
        throw new UnauthorizedException();
      });

      await expect(execute()).rejects.toBeInstanceOf(UnauthorizedException);

      expect(revocations.execute).not.toHaveBeenCalled();
    });

    it('requires restricted identity after access rejection', async () => {
      authentication.verifyAccessIdentity.mockRejectedValue(
        new UnauthorizedException(),
      );

      authentication.verifyRestrictedLogoutIdentity.mockRejectedValue(
        new UnauthorizedException(),
      );

      await expect(execute()).rejects.toBeInstanceOf(UnauthorizedException);

      expect(revocations.execute).not.toHaveBeenCalled();
    });

    it('requires the current refresh credential for restricted logout', async () => {
      authentication.verifyAccessIdentity.mockRejectedValue(
        new UnauthorizedException(),
      );

      authentication.verifyRestrictedLogoutIdentity.mockResolvedValue(identity);

      proofs.refresh.mockImplementation(() => {
        throw new UnauthorizedException();
      });

      await expect(execute()).rejects.toBeInstanceOf(UnauthorizedException);

      expect(revocations.execute).not.toHaveBeenCalled();
    });

    it('authorizes restricted logout with the exact selected refresh credential', async () => {
      authentication.verifyAccessIdentity.mockRejectedValue(
        new UnauthorizedException(),
      );

      authentication.verifyRestrictedLogoutIdentity.mockResolvedValue(identity);

      const credential = Buffer.alloc(32, 7).toString('base64url');
      const slot = 'c'.repeat(64);

      proofs.refresh.mockReturnValue({
        cookieSlot: slot,
        credential,
      });

      const refreshHash = new RefreshTokenService().hashPresentedToken(
        credential,
      );

      const result = await execute();

      expect(proofs.refresh).toHaveBeenCalledExactlyOnceWith(request, slot);

      expect(revocations.execute).toHaveBeenCalledExactlyOnceWith(
        identity,
        proof,
        {
          kind: 'RESTRICTED_ACCESS',
          refreshHash,
          refreshCookieSlot: slot,
        },
        expect.any(Date),
      );

      expect(result).toEqual({
        operationId,
        contextRevision: '8',
      });

      expect(JSON.stringify(result)).not.toContain(credential);
      expect(JSON.stringify(result)).not.toContain(refreshHash);
      expect(cookies.clear).toHaveBeenCalledExactlyOnceWith(
        response,
        'refresh',
        'd'.repeat(64),
      );
      expect(cookies.set).not.toHaveBeenCalled();
    });

    it('clears only the locked slot after revocation resolves', async () => {
      revocations.execute.mockImplementationOnce(async () => {
        expect(cookies.clear).not.toHaveBeenCalled();
        return {
          operationId,
          contextRevision: 8n,
          ownedRefreshCookieSlot: 'e'.repeat(64),
        };
      });

      expect(await execute()).toEqual({
        operationId,
        contextRevision: '8',
      });

      expect(cookies.clear).toHaveBeenCalledExactlyOnceWith(
        response,
        'refresh',
        'e'.repeat(64),
      );
    });

    it('preserves committed recovery when cookie clearing fails', async () => {
      vi.mocked(response.getHeader).mockReturnValue(['existing-cookie']);
      cookies.clear.mockImplementationOnce(() => {
        throw new Error('private response failure');
      });

      await expect(execute()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(revocations.execute).toHaveBeenCalledTimes(1);
      expect(response.setHeader).toHaveBeenCalledWith('Set-Cookie', [
        'existing-cookie',
      ]);
      expect(cookies.set).not.toHaveBeenCalled();
    });

    it('removes a partial cookie header when no previous header existed', async () => {
      cookies.clear.mockImplementationOnce(() => {
        throw new Error('private response failure');
      });

      await expect(execute()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(response.removeHeader).toHaveBeenCalledWith('Set-Cookie');
    });

    it('does not revoke if response header inspection fails', async () => {
      vi.mocked(response.getHeader).mockImplementationOnce(() => {
        throw new Error('private response failure');
      });

      await expect(execute()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(revocations.execute).not.toHaveBeenCalled();
      expect(cookies.clear).not.toHaveBeenCalled();
    });

    it('preserves revocation conflict without cookie mutation', async () => {
      revocations.execute.mockRejectedValue(new ConflictException());

      await expect(execute()).rejects.toBeInstanceOf(ConflictException);

      expect(cookies.clear).not.toHaveBeenCalled();
      expect(cookies.set).not.toHaveBeenCalled();
    });
  });

  describe('Logout preparation recovery', () => {
    it('returns safe preparation recovery metadata', async () => {
      operations.durablePreparationStatus.mockResolvedValue({
        requestId,
        outcome: 'ABANDONABLE',
        operationId,
        expiresAt,
      });

      expect(
        await service.preparationStatus(request, contextSlot, '7', requestId),
      ).toEqual({
        requestId,
        outcome: 'ABANDONABLE',
        operationId,
        expiresAt: expiresAt.toISOString(),
      });

      expect(
        operations.durablePreparationStatus,
      ).toHaveBeenCalledExactlyOnceWith(context, 'SESSION_LOGOUT', requestId);

      expect(cookies.set).not.toHaveBeenCalled();
    });

    it('cancels only the exact logout preparation', async () => {
      operations.cancelDurablePreparation.mockResolvedValue({
        requestId,
        cancelled: true,
      });

      expect(
        await service.cancelPreparation(request, contextSlot, '7', requestId),
      ).toEqual({
        requestId,
        cancelled: true,
      });

      expect(
        operations.cancelDurablePreparation,
      ).toHaveBeenCalledExactlyOnceWith(context, 'SESSION_LOGOUT', requestId);
    });

    it('rejects malformed recovery request identifiers', async () => {
      await expect(
        service.preparationStatus(request, contextSlot, '7', 'invalid'),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.cancelPreparation(request, contextSlot, '7', 'invalid'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(operations.durablePreparationStatus).not.toHaveBeenCalled();
      expect(operations.cancelDurablePreparation).not.toHaveBeenCalled();
    });
  });
});
