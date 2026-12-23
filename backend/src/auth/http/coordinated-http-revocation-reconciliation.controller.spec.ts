import {
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { CoordinatedHttpRevocationReconciliationController } from './coordinated-http-revocation-reconciliation.controller.js';
import type { AuthenticatedSessionService } from './authenticated-session.service.js';
import type { CoordinatedHttpCredentialService } from './coordinated-http-credential.service.js';
import type { CoordinatedRevocationService } from '../session/coordinated-revocation.service.js';

const identity = {
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
};

const body = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '7',
};

const proof = {
  cookieSlot: body.contextSlot,
  credential: 'synthetic-context-proof',
  expectedRevision: 7n,
};

function fixture() {
  const request = { query: {} } as Request;
  const authentication = {
    verifyAccessIdentity: vi.fn().mockResolvedValue(identity),
    verifyRestrictedLogoutIdentity: vi.fn(),
    requireActiveSession: vi.fn(),
  };
  const proofs = {
    context: vi.fn().mockReturnValue(proof),
  };
  const revocations = {
    execute: vi.fn().mockResolvedValue({ contextRevision: 8n }),
  };
  const controller = new CoordinatedHttpRevocationReconciliationController(
    authentication as unknown as AuthenticatedSessionService,
    proofs as unknown as CoordinatedHttpCredentialService,
    revocations as unknown as CoordinatedRevocationService,
  );
  return { request, authentication, proofs, revocations, controller };
}

describe('exact-session revocation reconciliation HTTP', () => {
  it('uses verified identity and exact context proof', async () => {
    const f = fixture();

    await expect(f.controller.reconcile(f.request, body)).resolves.toEqual({
      contextRevision: '8',
    });

    expect(f.proofs.context).toHaveBeenCalledWith(
      f.request,
      body.contextSlot,
      body.contextRevision,
    );
    expect(f.authentication.verifyAccessIdentity).toHaveBeenCalledWith(
      f.request,
    );
    expect(f.revocations.execute).toHaveBeenCalledWith(identity, proof, {
      kind: 'VERIFIED_RECONCILIATION',
    });
    expect(f.authentication.requireActiveSession).not.toHaveBeenCalled();
    expect(
      f.authentication.verifyRestrictedLogoutIdentity,
    ).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    {},
    { ...body, sessionId: identity.sessionId },
    { ...body, userId: identity.userId },
    { ...body, contextRevision: 7 },
    { ...body, contextRevision: '' },
    { ...body, contextSlot: 'a'.repeat(65) },
  ])('rejects invalid body %#', async (invalid) => {
    const f = fixture();
    await expect(
      f.controller.reconcile(f.request, invalid),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it.each([
    { ...proof, cookieSlot: null },
    { ...proof, credential: null },
    { ...proof, expectedRevision: '7' },
  ])('rejects malformed internal context proof %#', async (invalid) => {
    const f = fixture();
    f.proofs.context.mockReturnValueOnce(invalid);

    await expect(
      f.controller.reconcile(f.request, body),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it('rejects unexpected query parameters', async () => {
    const f = fixture();
    const request = {
      query: { sessionId: identity.sessionId },
    } as unknown as Request;
    await expect(f.controller.reconcile(request, body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it('does not fall back after signed identity rejection', async () => {
    const f = fixture();
    f.authentication.verifyAccessIdentity.mockRejectedValueOnce(
      new UnauthorizedException(),
    );
    await expect(
      f.controller.reconcile(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(
      f.authentication.verifyRestrictedLogoutIdentity,
    ).not.toHaveBeenCalled();
    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it('rejects missing context proof before mutation', async () => {
    const f = fixture();
    f.proofs.context.mockImplementationOnce(() => {
      throw new UnauthorizedException();
    });
    await expect(
      f.controller.reconcile(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
    new ServiceUnavailableException(),
  ])('preserves transaction failure classification %#', async (error) => {
    const f = fixture();
    f.revocations.execute.mockRejectedValueOnce(error);
    await expect(f.controller.reconcile(f.request, body)).rejects.toBe(error);
  });
});
