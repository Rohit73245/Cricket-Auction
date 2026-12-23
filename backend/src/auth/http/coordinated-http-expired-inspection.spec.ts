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
  CoordinatedHttpSessionInspectionController,
} from './coordinated-http-session-inspection.controller.js';

import {
  RefreshTokenService,
} from '../session/refresh-token.service.js';

const identity = {
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
  expiresAt: 1700000000,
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
  };

  const proofs = {
    context: vi.fn().mockReturnValue(proof),
    refresh: vi.fn().mockReturnValue(refresh),
  };

  const inspections = {
    inspect: vi.fn(),
    inspectExpired: vi.fn().mockResolvedValue({
      status: 'REVOKED_RECONCILIATION_REQUIRED',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: 7n,
    }),
  };

  const hash = vi.spyOn(
    RefreshTokenService.prototype,
    'hashPresentedToken',
  ).mockReturnValue(refreshHash);

  const args = [
    authentication,
    proofs,
    inspections,
  ] as unknown as ConstructorParameters<
    typeof CoordinatedHttpSessionInspectionController
  >;

  const controller =
    new CoordinatedHttpSessionInspectionController(...args);

  return {
    request,
    controller,
    authentication,
    proofs,
    inspections,
    hash,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('restricted expired inspection HTTP', () => {
  it('binds the restricted identity and retained credential', async () => {
    const f = fixture();

    const result = await f.controller.inspectExpired(
      f.request,
      body,
    );

    expect(
      f.authentication.verifyRestrictedLogoutIdentity,
    ).toHaveBeenCalledExactlyOnceWith(f.request);

    expect(
      f.authentication.verifyAccessIdentity,
    ).not.toHaveBeenCalled();

    expect(f.proofs.refresh).toHaveBeenCalledExactlyOnceWith(
      f.request,
      body.refreshSlot,
    );

    expect(f.hash).toHaveBeenCalledExactlyOnceWith(
      refresh.credential,
    );

    expect(
      f.inspections.inspectExpired,
    ).toHaveBeenCalledExactlyOnceWith(
      identity,
      proof,
      {
        refreshHash,
        refreshCookieSlot: body.refreshSlot,
      },
    );

    expect(f.inspections.inspect).not.toHaveBeenCalled();

    expect(result).toEqual({
      status: 'REVOKED_RECONCILIATION_REQUIRED',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: '7',
    });
  });

  it('rejects invalid signed identity', async () => {
    const f = fixture();

    f.authentication.verifyRestrictedLogoutIdentity
      .mockRejectedValue(new UnauthorizedException());

    await expect(
      f.controller.inspectExpired(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.inspections.inspectExpired).not.toHaveBeenCalled();
  });

  it('rejects missing refresh credentials', async () => {
    const f = fixture();

    f.proofs.refresh.mockImplementation(() => {
      throw new UnauthorizedException();
    });

    await expect(
      f.controller.inspectExpired(f.request, body),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.inspections.inspectExpired).not.toHaveBeenCalled();
  });

  it('rejects unexpected body fields', async () => {
    const f = fixture();

    await expect(
      f.controller.inspectExpired(
        f.request,
        { ...body, extra: true },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(f.inspections.inspectExpired).not.toHaveBeenCalled();
  });

  it('preserves backend conflicts without normal inspection fallback', async () => {
    const f = fixture();

    f.inspections.inspectExpired.mockRejectedValue(
      new ConflictException(),
    );

    await expect(
      f.controller.inspectExpired(f.request, body),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.inspections.inspect).not.toHaveBeenCalled();
  });
});
