import {
  BadRequestException,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedHttpRevocationReconciliationController,
} from './coordinated-http-revocation-reconciliation.controller.js';

import {
  RefreshTokenService,
} from '../session/refresh-token.service.js';

const identity = {
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
};

const body = {
  contextSlot: 'a'.repeat(64),
  contextRevision: '7',
  refreshSlot: 'b'.repeat(64),
};

const proof = {
  cookieSlot: body.contextSlot,
  credential: 'synthetic-context-proof',
  expectedRevision: 7n,
};

const refresh = {
  cookieSlot: body.refreshSlot,
  credential: 'synthetic-refresh-proof',
};

const refreshHash = 'c'.repeat(64);

function fixture() {
  const request = { query: {} } as Request;

  const authentication = {
    verifyAccessIdentity: vi.fn(),
    verifyRestrictedLogoutIdentity:
      vi.fn().mockResolvedValue(identity),
    requireActiveSession: vi.fn(),
  };

  const proofs = {
    context: vi.fn().mockReturnValue(proof),
    refresh: vi.fn().mockReturnValue(refresh),
  };

  const revocations = {
    execute: vi.fn().mockResolvedValue({
      contextRevision: 8n,
    }),
  };

  const hash = vi.spyOn(
    RefreshTokenService.prototype,
    'hashPresentedToken',
  ).mockReturnValue(refreshHash);

  const args = [
    authentication,
    proofs,
    revocations,
  ] as unknown as ConstructorParameters<
    typeof CoordinatedHttpRevocationReconciliationController
  >;

  const controller =
    new CoordinatedHttpRevocationReconciliationController(
      ...args,
    );

  return {
    request,
    authentication,
    proofs,
    revocations,
    hash,
    controller,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('restricted revoked-session reconciliation HTTP', () => {
  it('binds restricted identity and exact retained refresh proof', async () => {
    const f = fixture();

    const result = await f.controller.reconcileExpired(
      f.request,
      body,
    );

    expect(
      f.authentication.verifyRestrictedLogoutIdentity,
    ).toHaveBeenCalledExactlyOnceWith(f.request);

    expect(
      f.authentication.verifyAccessIdentity,
    ).not.toHaveBeenCalled();

    expect(
      f.authentication.requireActiveSession,
    ).not.toHaveBeenCalled();

    expect(f.proofs.context).toHaveBeenCalledExactlyOnceWith(
      f.request,
      body.contextSlot,
      body.contextRevision,
    );

    expect(f.proofs.refresh).toHaveBeenCalledExactlyOnceWith(
      f.request,
      body.refreshSlot,
    );

    expect(f.hash).toHaveBeenCalledExactlyOnceWith(
      refresh.credential,
    );

    expect(f.revocations.execute).toHaveBeenCalledExactlyOnceWith(
      identity,
      proof,
      {
        kind: 'RESTRICTED_REVOKED_RECONCILIATION',
        refreshHash,
        refreshCookieSlot: refresh.cookieSlot,
      },
    );

    expect(result).toEqual({ contextRevision: '8' });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('rejects invalid restricted signed identity', async () => {
    const f = fixture();

    f.authentication.verifyRestrictedLogoutIdentity
      .mockRejectedValue(new UnauthorizedException());

    await expect(
      f.controller.reconcileExpired(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.proofs.refresh).not.toHaveBeenCalled();
    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it('rejects invalid context credentials', async () => {
    const f = fixture();

    f.proofs.context.mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(
      f.controller.reconcileExpired(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it('rejects missing retained refresh credentials', async () => {
    const f = fixture();

    f.proofs.refresh.mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(
      f.controller.reconcileExpired(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it('rejects invalid refresh credentials during hashing', async () => {
    const f = fixture();

    f.hash.mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(
      f.controller.reconcileExpired(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it('rejects unexpected query parameters', async () => {
    const f = fixture();

    f.request.query = { unexpected: 'value' };

    await expect(
      f.controller.reconcileExpired(f.request, body),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it.each([
    { cookieSlot: null },
    { credential: null },
    { expectedRevision: '7' },
  ])('rejects malformed context proof %#', async (invalid) => {
    const f = fixture();

    f.proofs.context.mockReturnValue({
      ...proof,
      ...invalid,
    });

    await expect(
      f.controller.reconcileExpired(f.request, body),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it.each([
    { input: null },
    { input: [] },
    { input: {} },
    {
      input: {
        contextSlot: body.contextSlot,
        contextRevision: body.contextRevision,
      },
    },
    { input: { ...body, extra: true } },
    { input: { ...body, refreshSlot: '' } },
    { input: { ...body, refreshSlot: 123 } },
    { input: { ...body, refreshSlot: 'x'.repeat(65) } },
  ])('rejects malformed request body %#', async ({ input }) => {
    const f = fixture();

    await expect(
      f.controller.reconcileExpired(f.request, input),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(f.revocations.execute).not.toHaveBeenCalled();
  });

  it('preserves revoked-only backend authorization refusal', async () => {
    const f = fixture();

    f.revocations.execute.mockRejectedValue(
      new UnauthorizedException(),
    );

    await expect(
      f.controller.reconcileExpired(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.revocations.execute).toHaveBeenCalledTimes(1);
  });

  it('preserves unresolved-operation conflict without fallback', async () => {
    const f = fixture();

    f.revocations.execute.mockRejectedValue(
      new ConflictException(),
    );

    await expect(
      f.controller.reconcileExpired(f.request, body),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.revocations.execute).toHaveBeenCalledTimes(1);
    expect(
      f.authentication.verifyAccessIdentity,
    ).not.toHaveBeenCalled();
  });
});
