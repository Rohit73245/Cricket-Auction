import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { CoordinatedHttpSessionInspectionController } from './coordinated-http-session-inspection.controller.js';
import type { AuthenticatedSessionService } from './authenticated-session.service.js';
import type { CoordinatedHttpCredentialService } from './coordinated-http-credential.service.js';
import type { CoordinatedSessionInspectionService } from '../session/coordinated-session-inspection.service.js';
import { requiresStrictAuthJson } from '../validation/auth-json-routes.middleware.js';

const identity = {
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
  expiresAt: 1893456000,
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
  const authentication = {
    verifyAccessIdentity: vi.fn().mockResolvedValue(identity),
  };

  const proofs = { context: vi.fn().mockReturnValue(proof) };

  const inspections = {
    inspect: vi.fn().mockResolvedValue({
      status: 'ACTIVE',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: 7n,
      internalSecret: 'must-not-be-exposed',
    }),
  };

  const controller = new CoordinatedHttpSessionInspectionController(
    authentication as unknown as AuthenticatedSessionService,
    proofs as unknown as CoordinatedHttpCredentialService,
    inspections as unknown as CoordinatedSessionInspectionService,
  );

  return {
    controller,
    authentication,
    inspections,
    proofs,
    request: { query: {} } as Request,
  };
}

describe('Coordinated session inspection HTTP boundary', () => {
  it('binds signed identity and context proof with exact response projection', async () => {
    const f = fixture();

    await expect(f.controller.inspect(f.request, body)).resolves.toEqual({
      status: 'ACTIVE',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: '7',
    });

    expect(f.inspections.inspect).toHaveBeenCalledWith(identity, proof);
  });

  it('projects revoked authority requiring reconciliation without exposing internal evidence', async () => {
    const f = fixture();

    f.inspections.inspect.mockResolvedValueOnce({
      status: 'REVOKED_RECONCILIATION_REQUIRED',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: 7n,
      internalSecret: 'must-not-be-exposed',
    });

    await expect(f.controller.inspect(f.request, body)).resolves.toEqual({
      status: 'REVOKED_RECONCILIATION_REQUIRED',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: '7',
    });

    expect(f.inspections.inspect).toHaveBeenCalledWith(identity, proof);
  });

  it('rejects unexpected request-body fields', async () => {
    const f = fixture();

    await expect(
      f.controller.inspect(f.request, {
        ...body,
        sessionId: identity.sessionId,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(f.inspections.inspect).not.toHaveBeenCalled();
  });

  it('rejects query parameters', async () => {
    const f = fixture();

    await expect(
      f.controller.inspect(
        { query: { extra: 'invalid' } } as unknown as Request,
        body,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('never inspects a session after signed-identity rejection', async () => {
    const f = fixture();

    f.authentication.verifyAccessIdentity.mockRejectedValueOnce(
      new UnauthorizedException(),
    );

    await expect(f.controller.inspect(f.request, body)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(f.inspections.inspect).not.toHaveBeenCalled();
  });

  it('requires strict authentication JSON for the new endpoint', () => {
    expect(
      requiresStrictAuthJson(
        'POST',
        '/api/v1/auth/coordinated/session/inspect',
      ),
    ).toBe(true);
  });
});
