import { BadRequestException } from '@nestjs/common';

import type { Request, Response } from 'express';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedHttpLoginController,
} from './coordinated-http-login.controller.js';

import type {
  CoordinatedHttpLoginService,
} from './coordinated-http-login.service.js';

import {
  requiresStrictAuthJson,
} from '../validation/auth-json-routes.middleware.js';

function fixture() {
  const result = Object.freeze({
    userId: 'synthetic-user',
    sessionId: 'synthetic-session',
    contextRevision: '2',
  });

  const workflow = {
    login: vi.fn().mockResolvedValue(result),
  };

  const controller = new CoordinatedHttpLoginController(
    workflow as unknown as CoordinatedHttpLoginService,
  );

  const request = {
    query: {},
    headers: {},
  } as Request;

  const response = {} as Response;

  const body = {
    contextSlot: 'context-slot',
    contextRevision: '1',
    operationSlot: 'operation-slot',
    identifier: 'synthetic-user',
    password: 'synthetic-password',
  };

  return {
    result,
    workflow,
    controller,
    request,
    response,
    body,
    execute: (input: unknown = body) =>
      controller.login(input, request, response),
  };
}

describe('Coordinated email-login controller', () => {
  it('delegates only the approved fields', async () => {
    const f = fixture();

    expect(await f.execute()).toBe(f.result);

    expect(f.workflow.login)
      .toHaveBeenCalledExactlyOnceWith(
        f.request,
        f.response,
        f.body.contextSlot,
        f.body.contextRevision,
        f.body.operationSlot,
        {
          identifier: f.body.identifier,
          password: f.body.password,
        },
      );
  });

  it('preserves the exact password', async () => {
    const f = fixture();

    f.body.password = '  synthetic password  ';

    await f.execute();

    expect(f.workflow.login.mock.calls[0][5])
      .toEqual({
        identifier: f.body.identifier,
        password: f.body.password,
      });
  });

  it.each([
    'contextSlot',
    'contextRevision',
    'operationSlot',
    'identifier',
    'password',
  ])('rejects missing %s', async field => {
    const f = fixture();

    const body: Record<string, unknown> = {
      ...f.body,
    };

    delete body[field];

    await expect(f.execute(body))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.login).not.toHaveBeenCalled();
  });

  it.each([
    'contextCredential',
    'recoveryCredential',
    'refreshToken',
    'userId',
    'sessionId',
    'kind',
  ])('rejects unexpected field %s', async field => {
    const f = fixture();

    await expect(f.execute({
      ...f.body,
      [field]: 'unexpected',
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.login).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    {},
    123,
    true,
    'invalid',
  ])('rejects malformed body %#', async body => {
    const f = fixture();

    await expect(f.execute(body))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.login).not.toHaveBeenCalled();
  });

  it.each([
    'contextSlot',
    'contextRevision',
    'operationSlot',
    'identifier',
    'password',
  ])('rejects non-string %s', async field => {
    const f = fixture();

    await expect(f.execute({
      ...f.body,
      [field]: 123,
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.login).not.toHaveBeenCalled();
  });

  it('rejects query parameters', async () => {
    const f = fixture();

    f.request.query = { credential: 'unexpected' };

    await expect(f.execute())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.login).not.toHaveBeenCalled();
  });

  it('rejects authorization headers', async () => {
    const f = fixture();

    f.request.headers.authorization = 'Bearer unexpected';

    await expect(f.execute())
      .rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.login).not.toHaveBeenCalled();
  });

  it('rejects accessor properties without invoking them', async () => {
    const f = fixture();

    const getter = vi.fn(() => 'unexpected');

    const body = { ...f.body };

    Object.defineProperty(body, 'password', {
      enumerable: true,
      get: getter,
    });

    await expect(f.execute(body))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(getter).not.toHaveBeenCalled();
    expect(f.workflow.login).not.toHaveBeenCalled();
  });

  it('rejects symbol properties', async () => {
    const f = fixture();

    await expect(f.execute({
      ...f.body,
      [Symbol('unexpected')]: 'unexpected',
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(f.workflow.login).not.toHaveBeenCalled();
  });

  it.each([
    '/api/v1/auth/coordinated/login',
    '/API/V1/AUTH/COORDINATED/LOGIN',
    '/api/v1/auth/coordinated/login/',
    '/api/v1/auth/coordinated/login//',
  ])('requires strict JSON for %s', path => {
    expect(requiresStrictAuthJson('POST', path))
      .toBe(true);
  });

  it.each([
    'GET',
    'OPTIONS',
    'PUT',
    'PATCH',
    'DELETE',
  ])('preserves non-POST method %s', method => {
    expect(requiresStrictAuthJson(
      method,
      '/api/v1/auth/coordinated/login',
    )).toBe(false);
  });
});
