import {
  describe, expect, it, vi,
} from 'vitest';

import {
  BadRequestException,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedHttpStatusController,
} from './coordinated-http-status.controller.js';

type Dependency =
  ConstructorParameters<
    typeof CoordinatedHttpStatusController
  >[0];

function fixture() {
  const body = {
    contextSlot: 'a'.repeat(64),
    contextRevision: '2',
    operationSlot: 'b'.repeat(64),
    kind: 'EMAIL_LOGIN',
  };

  const request = {
    headers: {},
    query: {},
    cookies: {},
  } as unknown as Request;

  const workflow = {
    finalizeFailure: vi.fn().mockResolvedValue({
      outcome: 'FAILED',
      contextRevision: '2',
    }),
    status: vi.fn().mockResolvedValue({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '3',
    }),
  };

  const controller =
    new CoordinatedHttpStatusController(
      workflow as unknown as Dependency,
    );

  return { body, request, workflow, controller };
}

describe('CoordinatedHttpStatusController', () => {
  it('delegates exact validated input', async () => {
    const f = fixture();

    expect(
      await f.controller.status(f.body, f.request),
    ).toEqual({
      outcome: 'SESSION_COMMITTED',
      contextRevision: '3',
    });

    expect(f.workflow.status)
      .toHaveBeenCalledExactlyOnceWith(
        f.request,
        f.body.contextSlot,
        f.body.contextRevision,
        f.body.operationSlot,
        f.body.kind,
      );
  });

  it.each([
    'refreshSlot',
    'refreshToken',
    'accessToken',
    'userId',
    'sessionId',
    'recoveryCredential',
    'contextCredential',
    'signedEvidence',
    'operationId',
  ])('rejects unexpected field %s', async field => {
    const f = fixture();

    await expect(f.controller.status(
      { ...f.body, [field]: 'unexpected' },
      f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.status).not.toHaveBeenCalled();
  });

  it.each([
    'contextSlot',
    'contextRevision',
    'operationSlot',
    'kind',
  ])('rejects missing field %s', async field => {
    const f = fixture();

    const body: Record<string, unknown> = {
      ...f.body,
    };

    delete body[field];

    await expect(f.controller.status(
      body, f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.status).not.toHaveBeenCalled();
  });

  it.each([
    null, undefined, [], 123, 'invalid',
  ])('rejects invalid body', async body => {
    const f = fixture();

    await expect(f.controller.status(
      body, f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.status).not.toHaveBeenCalled();
  });

  it('rejects numeric revisions', async () => {
    const f = fixture();

    await expect(f.controller.status(
      { ...f.body, contextRevision: 2 },
      f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.status).not.toHaveBeenCalled();
  });

  it('rejects accessor properties', async () => {
    const f = fixture();

    const getter = vi.fn(() => 'EMAIL_LOGIN');
    const body = { ...f.body };

    Object.defineProperty(body, 'kind', {
      enumerable: true,
      get: getter,
    });

    await expect(f.controller.status(
      body, f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(getter).not.toHaveBeenCalled();
    expect(f.workflow.status).not.toHaveBeenCalled();
  });

  it('rejects query parameters', async () => {
    const f = fixture();

    const request = {
      ...f.request,
      query: { operationId: 'unexpected' },
    } as unknown as Request;

    await expect(f.controller.status(
      f.body, request,
    )).rejects.toMatchObject({ status: 400 });

    expect(f.workflow.status).not.toHaveBeenCalled();
  });

  it('rejects authorization headers', async () => {
    const f = fixture();

    const request = {
      ...f.request,
      headers: {
        authorization: 'Bearer unexpected',
      },
    } as unknown as Request;

    await expect(f.controller.status(
      f.body, request,
    )).rejects.toThrow();

    expect(f.workflow.status).not.toHaveBeenCalled();
  });

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
  ])('preserves workflow rejection', async error => {
    const f = fixture();

    f.workflow.status.mockRejectedValueOnce(error);

    await expect(f.controller.status(
      f.body, f.request,
    )).rejects.toBe(error);
  });
});

describe('CoordinatedHttpStatusController failure finalization', () => {
  it('delegates exact validated failure input', async () => {
    const f = fixture();

    await expect(
      f.controller.finalizeFailure(f.body, f.request),
    ).resolves.toEqual({
      outcome: 'FAILED',
      contextRevision: '2',
    });

    expect(f.workflow.finalizeFailure)
      .toHaveBeenCalledExactlyOnceWith(
        f.request,
        f.body.contextSlot,
        f.body.contextRevision,
        f.body.operationSlot,
        f.body.kind,
      );

    expect(f.workflow.status).not.toHaveBeenCalled();
  });

  it.each([
    'accessToken',
    'refreshToken',
    'recoveryCredential',
    'contextCredential',
    'password',
    'identifier',
    'userId',
    'sessionId',
    'operationId',
    'signedEvidence',
  ])('rejects unexpected field %s', async field => {
    const f = fixture();

    await expect(f.controller.finalizeFailure(
      { ...f.body, [field]: 'unexpected' },
      f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.finalizeFailure)
      .not.toHaveBeenCalled();
  });

  it.each([
    'contextSlot',
    'contextRevision',
    'operationSlot',
    'kind',
  ])('rejects missing field %s', async field => {
    const f = fixture();

    const body: Record<string, unknown> = {
      ...f.body,
    };

    delete body[field];

    await expect(f.controller.finalizeFailure(
      body, f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.finalizeFailure)
      .not.toHaveBeenCalled();
  });

  it('rejects query parameters', async () => {
    const f = fixture();

    const request = {
      ...f.request,
      query: { operationId: 'unexpected' },
    } as unknown as Request;

    await expect(f.controller.finalizeFailure(
      f.body, request,
    )).rejects.toMatchObject({ status: 400 });

    expect(f.workflow.finalizeFailure)
      .not.toHaveBeenCalled();
  });

  it('rejects authorization headers', async () => {
    const f = fixture();

    const request = {
      ...f.request,
      headers: {
        authorization: 'Bearer unexpected',
      },
    } as unknown as Request;

    await expect(f.controller.finalizeFailure(
      f.body, request,
    )).rejects.toThrow();

    expect(f.workflow.finalizeFailure)
      .not.toHaveBeenCalled();
  });

  it('rejects numeric revisions', async () => {
    const f = fixture();

    await expect(f.controller.finalizeFailure(
      { ...f.body, contextRevision: 2 },
      f.request,
    )).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.finalizeFailure)
      .not.toHaveBeenCalled();
  });

  it.each([
    new UnauthorizedException(),
    new ConflictException(),
  ])('preserves failure confirmation rejection', async error => {
    const f = fixture();

    f.workflow.finalizeFailure.mockRejectedValueOnce(error);

    await expect(f.controller.finalizeFailure(
      f.body, f.request,
    )).rejects.toBe(error);
  });
});
