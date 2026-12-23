import {
  describe, expect, it, vi,
} from 'vitest';

import {
  BadRequestException,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';

import {
  CoordinatedHttpStatusService,
} from './coordinated-http-status.service.js';

type Dependencies =
  ConstructorParameters<typeof CoordinatedHttpStatusService>;

function fixture() {
  const request = { headers: {}, cookies: {} };
  const proof = Object.freeze({
    context: {
      expectedRevision: 2n,
    },
    expectedKind: 'EMAIL_LOGIN',
  });

  const operations = {
    finalizeEmailLoginFailure: vi.fn().mockResolvedValue({
      outcome: 'FAILED',
      contextRevision: 2n,
      internalSecret: 'must-not-leak',
    }),
    status: vi.fn().mockResolvedValue({
      outcome: 'SESSION_COMMITTED',
      contextRevision: 3n,
      originalRevision: 2n,
      internalSecret: 'must-not-leak',
    }),
  };

  const proofs = {
    operation: vi.fn().mockReturnValue(proof),
  };

  const service = new CoordinatedHttpStatusService(
    operations as unknown as Dependencies[0],
    proofs as unknown as Dependencies[1],
  );

  const execute = (kind: unknown = 'EMAIL_LOGIN') =>
    service.status(
      request, 'context-slot', '2',
      'operation-slot', kind,
    );

  const finalize = (kind: unknown = 'EMAIL_LOGIN') =>
    service.finalizeFailure(
      request, 'context-slot', '2',
      'operation-slot', kind,
    );

  return {
    request, proof, operations, proofs, execute, finalize,
  };
}

describe('CoordinatedHttpStatusService', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('binds operation kind %s', async kind => {
    const f = fixture();

    const outcome =
      kind === 'GOOGLE_CHALLENGE'
        ? 'PENDING'
        : 'SESSION_COMMITTED';
    const contextRevision =
      kind === 'GOOGLE_CHALLENGE' ? 2n : 3n;

    f.operations.status.mockResolvedValueOnce({
      outcome,
      contextRevision,
      originalRevision: 2n,
      internalSecret: 'must-not-leak',
    });

    const result = await f.execute(kind);

    expect(f.proofs.operation)
      .toHaveBeenCalledExactlyOnceWith(
        f.request, 'context-slot', '2',
        'operation-slot', kind,
      );

    expect(f.operations.status)
      .toHaveBeenCalledExactlyOnceWith(f.proof);

    expect(result).toEqual({
      outcome,
      contextRevision: contextRevision.toString(),
      originalRevision: '2',
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    'PENDING',
  ])('rejects invalid projected outcome %s', async outcome => {
    const f = fixture();

    f.operations.status.mockResolvedValueOnce({
      outcome,
      contextRevision: 9007199254740993n,
      originalRevision: 9007199254740992n,
      internalSecret: 'hidden',
      userId: 'hidden-user',
      sessionId: 'hidden-session',
    });

    await expect(f.execute())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it.each([
    ['PENDING', 'EMAIL_LOGIN', 2n, 2n],
    ['SESSION_COMMITTED', 'EMAIL_LOGIN', 2n, 3n],
    ['ACCOUNT_COMMITTED', 'GOOGLE_ENROLLMENT', 2n, 2n],
    ['REPLAY_REVOKED', 'SESSION_REFRESH', 2n, 3n],
    ['ACKNOWLEDGED', 'EMAIL_LOGIN', 2n, 3n],
    ['RECOVERED', 'EMAIL_LOGIN', 2n, 4n],
    ['HANDED_OFF', 'GOOGLE_LOGIN', 2n, 2n],
    ['SUPERSEDED', 'EMAIL_LOGIN', 2n, 4n],
  ] as const)(
    'projects valid outcome %s without secrets',
    async (outcome, kind, originalRevision, contextRevision) => {
      const f = fixture();

      f.operations.status.mockResolvedValueOnce({
        outcome,
        contextRevision,
        originalRevision,
        internalSecret: 'hidden',
        userId: 'hidden-user',
        sessionId: 'hidden-session',
      });

      expect(await f.execute(kind)).toEqual({
        outcome,
        contextRevision: contextRevision.toString(),
        originalRevision: originalRevision.toString(),
      });
    },
  );

  it('rejects outcome-inconsistent authoritative revisions', async () => {
    const f = fixture();

    f.operations.status.mockResolvedValueOnce({
      outcome: 'SESSION_COMMITTED',
      contextRevision: 4n,
      originalRevision: 2n,
    });

    await expect(f.execute())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it.each([
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
    '',
    null,
    123,
    {},
    [],
  ])('rejects unsupported operation kind', async kind => {
    const f = fixture();

    await expect(f.execute(kind))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.operations.status).not.toHaveBeenCalled();
  });

  it.each([
    null, undefined, 0n, -1n, 4n, '2', 2,
    9223372036854775808n,
  ])('rejects invalid original revision %#', async originalRevision => {
    const f = fixture();

    f.operations.status.mockResolvedValueOnce({
      outcome: 'SESSION_COMMITTED',
      contextRevision: 3n,
      originalRevision,
    });

    await expect(f.execute())
      .rejects.toBeInstanceOf(ConflictException);

    expect(f.operations.finalizeEmailLoginFailure)
      .not.toHaveBeenCalled();
  });

  it('rejects invalid credential proof', async () => {
    const f = fixture();

    const error = new UnauthorizedException();

    f.proofs.operation.mockImplementationOnce(() => {
      throw error;
    });

    await expect(f.execute()).rejects.toBe(error);

    expect(f.operations.status).not.toHaveBeenCalled();
  });

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
  ])('preserves core rejection', async error => {
    const f = fixture();

    f.operations.status.mockRejectedValueOnce(error);

    await expect(f.execute()).rejects.toBe(error);
  });
});

describe('CoordinatedHttpStatusService failure finalization', () => {
  it('authenticates and finalizes the exact email operation', async () => {
    const f = fixture();

    const result = await f.finalize();

    expect(f.proofs.operation)
      .toHaveBeenCalledExactlyOnceWith(
        f.request, 'context-slot', '2',
        'operation-slot', 'EMAIL_LOGIN',
      );

    expect(f.operations.finalizeEmailLoginFailure)
      .toHaveBeenCalledExactlyOnceWith(f.proof);

    expect(f.operations.status).not.toHaveBeenCalled();

    expect(result).toEqual({
      outcome: 'FAILED',
      contextRevision: '2',
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'GOOGLE_CHALLENGE',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    '',
    null,
    123,
    {},
    [],
  ])('rejects non-email operation kind', async kind => {
    const f = fixture();

    await expect(f.finalize(kind))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();

    expect(f.operations.finalizeEmailLoginFailure)
      .not.toHaveBeenCalled();
  });

  it.each([
    'PENDING',
    'SESSION_COMMITTED',
    'ACCOUNT_COMMITTED',
    'ACKNOWLEDGED',
    'RECOVERED',
    'REPLAY_REVOKED',
    'HANDED_OFF',
    'SUPERSEDED',
    'UNAVAILABLE',
  ])('rejects non-failure outcome %s', async outcome => {
    const f = fixture();

    f.operations.finalizeEmailLoginFailure
      .mockResolvedValueOnce({
        outcome,
        contextRevision: 2n,
      });

    await expect(f.finalize())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it.each([
    0n, 1n, 3n, '2', 2, null,
  ])('rejects invalid or mismatched revision', async revision => {
    const f = fixture();

    f.operations.finalizeEmailLoginFailure
      .mockResolvedValueOnce({
        outcome: 'FAILED',
        contextRevision: revision,
      });

    await expect(f.finalize())
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects invalid credential proof before finalization', async () => {
    const f = fixture();
    const error = new UnauthorizedException();

    f.proofs.operation.mockImplementationOnce(() => {
      throw error;
    });

    await expect(f.finalize()).rejects.toBe(error);

    expect(f.operations.finalizeEmailLoginFailure)
      .not.toHaveBeenCalled();
  });

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
  ])('preserves core finalization rejection', async error => {
    const f = fixture();

    f.operations.finalizeEmailLoginFailure
      .mockRejectedValueOnce(error);

    await expect(f.finalize()).rejects.toBe(error);

    expect(f.operations.status).not.toHaveBeenCalled();
  });

  it('preserves read-only failed outcome projection', async () => {
    const f = fixture();

    f.operations.status.mockResolvedValueOnce({
      outcome: 'FAILED',
      contextRevision: 2n,
      originalRevision: 2n,
      internalSecret: 'hidden',
    });

    await expect(f.execute()).resolves.toEqual({
      outcome: 'FAILED',
      contextRevision: '2',
      originalRevision: '2',
    });

    expect(f.operations.finalizeEmailLoginFailure)
      .not.toHaveBeenCalled();
  });
});
