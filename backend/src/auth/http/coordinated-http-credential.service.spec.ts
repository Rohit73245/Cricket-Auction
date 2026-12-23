import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';

import type { Request } from 'express';

import {
  CoordinatedHttpCredentialService,
} from './coordinated-http-credential.service.js';

import {
  CoordinatedCredentialCookieService,
} from '../cookies/coordinated-credential-cookie.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

describe('CoordinatedHttpCredentialService', () => {
  const credentials =
    new BrowserContextCredentialService();

  const context = credentials.generate();
  const operation = credentials.generate();
  const refresh = credentials.generate();

  const cookies = new CoordinatedCredentialCookieService({
    cookie: { secure: true },
  } as ConstructorParameters<
    typeof CoordinatedCredentialCookieService
  >[0]);

  const service =
    new CoordinatedHttpCredentialService(cookies);

  const contextName =
    `cricket_auction_context_${context.cookieSlot}`;

  const operationName =
    `cricket_auction_operation_${operation.cookieSlot}`;

  const refreshName =
    `cricket_auction_refresh_${refresh.cookieSlot}`;

  const entries = {
    [contextName]: context.credential,
    [operationName]: operation.credential,
    [refreshName]: refresh.credential,
  };

  function request(
    values: Record<string, string> = entries,
  ): Pick<Request, 'headers' | 'cookies'> {
    return {
      headers: {
        cookie: Object.entries(values)
          .map(([name, value]) => `${name}=${value}`)
          .join('; '),
      },
      cookies: values,
    };
  }

  it.each([
    ['0', 0n],
    ['1', 1n],
    ['9007199254740993', 9007199254740993n],
    ['9223372036854775807', 9223372036854775807n],
  ])('parses canonical revision %s', (value, expected) => {
    expect(service.parseRevision(value)).toBe(expected);
  });

  it.each([
    '',
    '00',
    '01',
    '-1',
    '+1',
    '1.0',
    '1e3',
    ' 1',
    '1 ',
    '1\n',
    '9223372036854775808',
    '99999999999999999999999999999',
    0,
    1,
    1n,
    null,
    undefined,
    {},
    [],
  ])('rejects invalid revision %s', value => {
    expect(() => service.parseRevision(value))
      .toThrow(BadRequestException);
  });

  it('extracts an immutable context proof', () => {
    const result = service.context(
      request(),
      context.cookieSlot,
      '2',
    );

    expect(result).toEqual({
      cookieSlot: context.cookieSlot,
      credential: context.credential,
      expectedRevision: 2n,
    });

    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ] as const)('extracts operation proof for %s', kind => {
    const result = service.operation(
      request(),
      context.cookieSlot,
      '2',
      operation.cookieSlot,
      kind,
    );

    expect(result).toEqual({
      context: {
        cookieSlot: context.cookieSlot,
        credential: context.credential,
        expectedRevision: 2n,
      },
      recoveryCookieSlot: operation.cookieSlot,
      recoveryCredential: operation.credential,
      expectedKind: kind,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.context)).toBe(true);
  });

  it('rejects a missing context credential', () => {
    expect(() => service.context(
      request({}),
      context.cookieSlot,
      '0',
    )).toThrow(UnauthorizedException);
  });

  it('rejects a missing operation credential', () => {
    expect(() => service.operation(
      request({
        [contextName]: context.credential,
      }),
      context.cookieSlot,
      '0',
      operation.cookieSlot,
      'EMAIL_LOGIN',
    )).toThrow(UnauthorizedException);
  });

  it('rejects identical context and operation slots', () => {
    expect(() => service.operation(
      request(),
      context.cookieSlot,
      '0',
      context.cookieSlot,
      'EMAIL_LOGIN',
    )).toThrow(BadRequestException);
  });

  it('rejects identical context and operation credentials', () => {
    expect(() => service.operation(
      request({
        [contextName]: context.credential,
        [operationName]: context.credential,
      }),
      context.cookieSlot,
      '0',
      operation.cookieSlot,
      'EMAIL_LOGIN',
    )).toThrow(UnauthorizedException);
  });

  it.each([
    '',
    'invalid',
    'A'.repeat(64),
    null,
    undefined,
  ])('rejects invalid slot %s', slot => {
    expect(() => service.context(
      request(),
      slot,
      '0',
    )).toThrow(BadRequestException);

    expect(() => service.operation(
      request(),
      context.cookieSlot,
      '0',
      slot,
      'EMAIL_LOGIN',
    )).toThrow(BadRequestException);

    expect(() => service.refresh(
      request(),
      slot,
    )).toThrow(BadRequestException);
  });

  it('rejects duplicate operation cookies', () => {
    const req = request();

    req.headers.cookie +=
      `; ${operationName}=${operation.credential}`;

    expect(() => service.operation(
      req,
      context.cookieSlot,
      '0',
      operation.cookieSlot,
      'EMAIL_LOGIN',
    )).toThrow(UnauthorizedException);
  });

  it('extracts only the selected refresh credential', () => {
    expect(service.refresh(
      request(),
      refresh.cookieSlot,
    )).toEqual({
      cookieSlot: refresh.cookieSlot,
      credential: refresh.credential,
    });
  });

  it('rejects absent refresh credentials', () => {
    expect(() => service.refresh(
      request({}),
      refresh.cookieSlot,
    )).toThrow(UnauthorizedException);
  });

  it('rejects an unrelated refresh slot', () => {
    expect(() => service.refresh(
      request(),
      operation.cookieSlot,
    )).toThrow(UnauthorizedException);
  });

  it('rejects malformed refresh credentials', () => {
    expect(() => service.refresh(
      request({ [refreshName]: 'invalid' }),
      refresh.cookieSlot,
    )).toThrow(UnauthorizedException);
  });
});
