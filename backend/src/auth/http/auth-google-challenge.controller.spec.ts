import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

import type {
  AuthConfig,
} from '../../config/auth.config.js';

import type {
  GoogleChallengeIssuanceService,
} from '../google/google-challenge-issuance.service.js';

import type {
  GoogleChallengeCookieService,
} from '../google/google-challenge-cookie.service.js';

import {
  AuthGoogleChallengeController,
} from './auth-google-challenge.controller.js';

const NONCE = Buffer.alloc(32, 1).toString('base64url');
const BINDING = Buffer.alloc(32, 2).toString('base64url');

const TIMING = Object.freeze({
  remainingMs: 299000,
  observedAtMs: 100,
});

const ISSUED = Object.freeze({
  nonce: NONCE,
  browserBinding: BINDING,
  expiresAt: '2026-12-11T12:05:00.000Z',
  timing: TIMING,
});

const UNAVAILABLE =
  'Google authentication is temporarily unavailable.';

const INVALID = 'Invalid authentication request.';

function fixture(enabled = true) {
  const config = {
    google: enabled
      ? { clientId: 'synthetic-google-client-id' }
      : null,
  } as unknown as AuthConfig;

  const issue = vi.fn().mockResolvedValue(ISSUED);
  const set = vi.fn();

  const challenges = {
    issue,
  } as unknown as GoogleChallengeIssuanceService;

  const cookies = {
    set,
  } as unknown as GoogleChallengeCookieService;

  const request = {
    query: Object.create(null),
    headers: {},
  } as Request;

  const getHeader = vi.fn<() =>
    string | number | string[] | undefined
  >().mockReturnValue(undefined);

  const setHeader = vi.fn();
  const removeHeader = vi.fn();

  const response = {
    getHeader,
    setHeader,
    removeHeader,
  } as unknown as Response;

  const controller = new AuthGoogleChallengeController(
    config,
    challenges,
    cookies,
  );

  const run = (
    body: unknown = {},
    req: Request = request,
  ) => controller.issue(body, req, response);

  return {
    controller,
    issue,
    set,
    request,
    response,
    getHeader,
    setHeader,
    removeHeader,
    run,
  };
}

describe('Google challenge HTTP controller', () => {
  it('returns only the nonce and expiry', async () => {
    const f = fixture();

    const result = await f.run();

    expect(result).toEqual({
      nonce: NONCE,
      expiresAt: ISSUED.expiresAt,
    });

    expect(Object.keys(result).sort()).toEqual([
      'expiresAt',
      'nonce',
    ]);

    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(BINDING);

    expect(f.issue).toHaveBeenCalledTimes(1);

    expect(f.set).toHaveBeenCalledExactlyOnceWith(
      f.response,
      BINDING,
      TIMING,
    );
  });

  it('accepts a null-prototype empty JSON object', async () => {
    const f = fixture();

    await expect(
      f.run(Object.create(null)),
    ).resolves.toEqual({
      nonce: NONCE,
      expiresAt: ISSUED.expiresAt,
    });
  });

  it('does not issue a challenge when Google is disabled', async () => {
    const f = fixture(false);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.issue).not.toHaveBeenCalled();
    expect(f.set).not.toHaveBeenCalled();
    expect(f.getHeader).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    '',
    42,
    true,
    new Date(),
    { nonce: NONCE },
    { browserBinding: BINDING },
    { credential: 'unexpected' },
    { [Symbol('unexpected')]: true },
    Object.create({ inherited: true }),
  ])('rejects invalid challenge body %#', async body => {
    const f = fixture();

    await expect(f.run(body)).rejects.toMatchObject({
      status: 400,
      message: INVALID,
    });

    expect(f.issue).not.toHaveBeenCalled();
    expect(f.set).not.toHaveBeenCalled();
  });

  it('rejects an undefined body', async () => {
    const f = fixture();

    await expect(
      f.controller.issue(
        undefined,
        f.request,
        f.response,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: INVALID,
    });

    expect(f.issue).not.toHaveBeenCalled();
  });

  it('rejects nonenumerable fields', async () => {
    const f = fixture();
    const body = {};

    Object.defineProperty(body, 'hidden', {
      value: 'unexpected',
      enumerable: false,
    });

    await expect(f.run(body)).rejects.toMatchObject({
      status: 400,
      message: INVALID,
    });

    expect(f.issue).not.toHaveBeenCalled();
  });

  it('rejects accessors without invoking them', async () => {
    const f = fixture();
    const getter = vi.fn();
    const body = {};

    Object.defineProperty(body, 'unexpected', {
      enumerable: true,
      get: getter,
    });

    await expect(f.run(body)).rejects.toMatchObject({
      status: 400,
      message: INVALID,
    });

    expect(getter).not.toHaveBeenCalled();
    expect(f.issue).not.toHaveBeenCalled();
  });

  it.each([
    { nonce: NONCE },
    { token: 'unexpected' },
    { redirect: 'unexpected' },
  ])('rejects query parameters %#', async query => {
    const f = fixture();

    const request = {
      ...f.request,
      query,
    } as unknown as Request;

    await expect(f.run({}, request)).rejects.toMatchObject({
      status: 400,
      message: INVALID,
    });

    expect(f.issue).not.toHaveBeenCalled();
  });

  it.each([
    '',
    'Bearer synthetic-token',
    'Basic synthetic-token',
  ])('rejects authorization header %#', async authorization => {
    const f = fixture();

    const request = {
      ...f.request,
      headers: { authorization },
    } as Request;

    await expect(f.run({}, request)).rejects.toMatchObject({
      status: 400,
      message: INVALID,
    });

    expect(f.issue).not.toHaveBeenCalled();
  });

  it('snapshots cookies before challenge issuance', async () => {
    const f = fixture();

    f.getHeader.mockImplementation(() => {
      expect(f.issue).not.toHaveBeenCalled();
      return undefined;
    });

    f.set.mockImplementation(() => {
      expect(f.issue).toHaveBeenCalledTimes(1);
    });

    await f.run();
  });

  it('does not issue a challenge if header inspection fails', async () => {
    const f = fixture();

    f.getHeader.mockImplementation(() => {
      throw new Error('private header error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.issue).not.toHaveBeenCalled();
    expect(f.set).not.toHaveBeenCalled();
  });

  it('sanitizes challenge persistence failures', async () => {
    const f = fixture();

    f.issue.mockRejectedValue(
      new Error('private database failure ' + BINDING),
    );

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.set).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    {},
    { ...ISSUED, nonce: 'invalid' },
    { ...ISSUED, browserBinding: 'invalid' },
    { ...ISSUED, browserBinding: NONCE },
    { ...ISSUED, expiresAt: null },
    { ...ISSUED, expiresAt: 123 },
    { ...ISSUED, expiresAt: 'invalid-date' },
    { ...ISSUED, expiresAt: '2026-12-11' },
  ])('rejects malformed issuance result %#', async issued => {
    const f = fixture();

    f.issue.mockResolvedValue(issued);

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.set).not.toHaveBeenCalled();
  });

  it('removes partial cookie output when no previous cookie exists', async () => {
    const f = fixture();

    f.set.mockImplementation(() => {
      throw new Error('private cookie error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.removeHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
    );

    expect(f.setHeader).not.toHaveBeenCalled();
  });

  it('restores an existing cookie header on failure', async () => {
    const f = fixture();

    f.getHeader.mockReturnValue('unrelated=existing');

    f.set.mockImplementation(() => {
      throw new Error('private cookie error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
      'unrelated=existing',
    );

    expect(f.removeHeader).not.toHaveBeenCalled();
  });

  it('restores a copied cookie array after partial mutation', async () => {
    const f = fixture();

    const existing = [
      'unrelated=first',
      'another=second',
    ];

    f.getHeader.mockReturnValue(existing);

    f.set.mockImplementation(() => {
      existing.push('partial=unexpected');
      throw new Error('private cookie error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });

    expect(f.setHeader).toHaveBeenCalledExactlyOnceWith(
      'Set-Cookie',
      ['unrelated=first', 'another=second'],
    );
  });

  it('sanitizes header restoration failures', async () => {
    const f = fixture();

    f.set.mockImplementation(() => {
      throw new Error('private cookie error');
    });

    f.removeHeader.mockImplementation(() => {
      throw new Error('private restoration error');
    });

    await expect(f.run()).rejects.toMatchObject({
      status: 503,
      message: UNAVAILABLE,
    });
  });

  it('does not restore headers after successful issuance', async () => {
    const f = fixture();

    await f.run();

    expect(f.removeHeader).not.toHaveBeenCalled();
    expect(f.setHeader).not.toHaveBeenCalled();
  });
});
