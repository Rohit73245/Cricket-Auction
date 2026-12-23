import {
  describe, expect, it, vi,
} from 'vitest';

import {
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedHttpGoogleSuccessorService,
} from './coordinated-http-google-successor.service.js';

import {
  CoordinatedHttpGoogleSuccessorController,
} from './coordinated-http-google-successor.controller.js';

type Dependencies = ConstructorParameters<
  typeof CoordinatedHttpGoogleSuccessorService
>;

function fixture() {
  const body = {
    contextSlot: 'a'.repeat(64),
    contextRevision: '2',
    predecessorSlot: 'b'.repeat(64),
    successorSlot: 'c'.repeat(64),
  };

  const request = {
    headers: {},
    query: {},
    cookies: {},
  } as unknown as Request;

  const predecessor = Object.freeze({
    expectedKind: 'GOOGLE_LOGIN',
  });

  const successor = Object.freeze({
    expectedKind: 'GOOGLE_ENROLLMENT',
  });

  const proofs = {
    operation: vi.fn()
      .mockReturnValueOnce(predecessor)
      .mockReturnValueOnce(successor),
  };

  const response = {
    verified: true,
    predecessorOperationId:
      '10000000-0000-4000-8000-000000000001',
    successorOperationId:
      '10000000-0000-4000-8000-000000000002',
    contextRevision: 2n,
    operationExpiresAt:
      new Date('2026-12-16T06:00:00.000Z'),
    enrollmentExpiresAt:
      new Date('2026-12-15T06:05:00.000Z'),
    enrollmentSlot: 'd'.repeat(64),
    internalSecret: 'must-not-leak',
    recoveryCredential: 'must-not-leak',
    token: 'must-not-leak',
    userId: 'must-not-leak',
  };

  const verification = {
    verify: vi.fn().mockResolvedValue(response),
  };

  const service = new CoordinatedHttpGoogleSuccessorService(
    verification as unknown as Dependencies[0],
    proofs as unknown as Dependencies[1],
  );

  const controller =
    new CoordinatedHttpGoogleSuccessorController(service);

  const execute = () => controller.verify(body, request);

  return {
    body, request, predecessor, successor,
    proofs, verification, response,
    service, controller, execute,
  };
}

describe('coordinated Google successor HTTP verification', () => {
  it('binds both operation credentials and projects safe metadata', async () => {
    const f = fixture();
    const result = await f.execute();

    expect(f.proofs.operation).toHaveBeenCalledTimes(2);

    expect(f.proofs.operation).toHaveBeenNthCalledWith(
      1, f.request, f.body.contextSlot, '2',
      f.body.predecessorSlot, 'GOOGLE_LOGIN',
    );

    expect(f.proofs.operation).toHaveBeenNthCalledWith(
      2, f.request, f.body.contextSlot, '2',
      f.body.successorSlot, 'GOOGLE_ENROLLMENT',
    );

    expect(f.verification.verify)
      .toHaveBeenCalledExactlyOnceWith(
        f.predecessor, f.successor,
      );

    expect(result).toEqual({
      verified: true,
      predecessorOperationId:
        f.response.predecessorOperationId,
      successorOperationId:
        f.response.successorOperationId,
      contextRevision: '2',
      operationExpiresAt:
        '2026-12-16T06:00:00.000Z',
      enrollmentExpiresAt:
        '2026-12-15T06:05:00.000Z',
      enrollmentSlot: 'd'.repeat(64),
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('must-not-leak');
  });

  it.each([
    'contextSlot',
    'contextRevision',
    'predecessorSlot',
    'successorSlot',
  ])('rejects missing field %s', async field => {
    const f = fixture();
    const body: Record<string, unknown> = { ...f.body };

    delete body[field];

    await expect(f.controller.verify(body, f.request))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.verification.verify).not.toHaveBeenCalled();
  });

  it.each([
    'kind',
    'operationId',
    'predecessorOperationId',
    'successorOperationId',
    'enrollmentSlot',
    'token',
    'credential',
    'recoveryCredential',
    'accessToken',
    'refreshToken',
    'userId',
    'sessionId',
    'fullName',
  ])('rejects unexpected field %s', async field => {
    const f = fixture();

    await expect(f.controller.verify({
      ...f.body, [field]: 'unexpected',
    }, f.request)).rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.verification.verify).not.toHaveBeenCalled();
  });

  it.each([
    null, undefined, [], 123, 'invalid',
  ])('rejects malformed request body', async body => {
    const f = fixture();

    await expect(f.controller.verify(body, f.request))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
  });

  it.each([
    'predecessor-context',
    'successor-context',
    'predecessor-successor',
  ])('rejects slot collision %s', async collision => {
    const f = fixture();

    if (collision === 'predecessor-context') {
      f.body.predecessorSlot = f.body.contextSlot;
    } else if (collision === 'successor-context') {
      f.body.successorSlot = f.body.contextSlot;
    } else {
      f.body.successorSlot = f.body.predecessorSlot;
    }

    await expect(f.execute())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
    expect(f.verification.verify).not.toHaveBeenCalled();
  });

  it('rejects numeric revision', async () => {
    const f = fixture();

    await expect(f.controller.verify({
      ...f.body, contextRevision: 2,
    }, f.request)).rejects.toBeInstanceOf(BadRequestException);

    expect(f.proofs.operation).not.toHaveBeenCalled();
  });

  it('rejects accessor properties without invoking them', async () => {
    const f = fixture();
    const getter = vi.fn(() => f.body.successorSlot);

    Object.defineProperty(f.body, 'successorSlot', {
      enumerable: true,
      get: getter,
    });

    await expect(f.execute())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(getter).not.toHaveBeenCalled();
    expect(f.proofs.operation).not.toHaveBeenCalled();
  });

  it('rejects query parameters', async () => {
    const f = fixture();

    await expect(f.controller.verify(f.body, {
      ...f.request,
      query: { unexpected: 'value' },
    } as unknown as Request)).rejects.toThrow();

    expect(f.proofs.operation).not.toHaveBeenCalled();
  });

  it('rejects Authorization headers', async () => {
    const f = fixture();

    await expect(f.controller.verify(f.body, {
      ...f.request,
      headers: { authorization: 'Bearer unexpected' },
    } as unknown as Request)).rejects.toThrow();

    expect(f.proofs.operation).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    'rejects invalid credential proof %s',
    async position => {
      const f = fixture();
      const error = new UnauthorizedException();

      f.proofs.operation.mockReset();

      if (position === 2) {
        f.proofs.operation.mockReturnValueOnce(f.predecessor);
      }

      f.proofs.operation.mockImplementationOnce(() => {
        throw error;
      });

      await expect(f.execute()).rejects.toBe(error);
      expect(f.verification.verify).not.toHaveBeenCalled();
    },
  );

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
    new ServiceUnavailableException(),
  ])('preserves verification rejection', async error => {
    const f = fixture();

    f.verification.verify.mockRejectedValueOnce(error);

    await expect(f.execute()).rejects.toBe(error);
  });
});
