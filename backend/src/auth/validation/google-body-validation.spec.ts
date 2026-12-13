import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';

import {
  AuthBodyValidationPipe,
} from './auth-body-validation.pipe.js';

import {
  GoogleAuthenticationDto,
  GoogleEnrollmentDto,
} from '../dto/google-auth.dto.js';

const NONCE = Buffer.alloc(32, 1).toString('base64url');
const TOKEN = Buffer.alloc(32, 2).toString('base64url');

const AUTH = Object.freeze({
  credential: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2ln',
  nonce: NONCE,
});

const ENROLLMENT = Object.freeze({
  token: TOKEN,
  fullName: 'Google Test User',
  username: 'google_test',
});

const auth = new AuthBodyValidationPipe(
  'GOOGLE_AUTHENTICATION',
);

const enrollment = new AuthBodyValidationPipe(
  'GOOGLE_ENROLLMENT',
);

async function reject(
  pipe: AuthBodyValidationPipe,
  body: unknown,
): Promise<void> {
  await expect(pipe.transform(body)).rejects.toMatchObject({
    status: 400,
    message: 'Invalid authentication request.',
  });
}

describe('Google authentication body validation', () => {
  it('accepts exactly the supported authentication fields', async () => {
    const result = await auth.transform({ ...AUTH });

    expect(result).toBeInstanceOf(GoogleAuthenticationDto);
    expect(result).toEqual(AUTH);
  });

  it('accepts a plain null-prototype request', async () => {
    const body = Object.assign(Object.create(null), AUTH);

    expect(await auth.transform(body)).toEqual(AUTH);
  });

  it.each([
    null,
    undefined,
    [],
    '',
    42,
    true,
    {},
    new Date(),
  ])('rejects invalid request structure %#', async (body) => {
    await reject(auth, body);
  });

  it.each([
    '',
    'not-a-jwt',
    'a.b',
    'a.b.c.d',
    'a..c',
    'a.b.c=',
    'a.b.c ',
    ' a.b.c',
    'a.b.c\\n',
    'a'.repeat(8192) + '.b.c',
    null,
    42,
    {},
    [],
  ])('rejects malformed credential %#', async (credential) => {
    await reject(auth, { ...AUTH, credential });
  });

  it.each([
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + 'B',
    NONCE + '=',
    NONCE + ' ',
    null,
    123,
    {},
  ])('rejects invalid or noncanonical nonce %#', async (nonce) => {
    await reject(auth, { ...AUTH, nonce });
  });

  it.each([
    'browserBinding',
    'email',
    'subject',
    'userId',
    'emailVerified',
    'token',
    'username',
    'password',
    'refreshToken',
    '__proto__',
    'constructor',
  ])('rejects unexpected field %s', async (field) => {
    await reject(auth, {
      ...AUTH,
      [field]: 'unexpected',
    });
  });

  it('rejects missing credential', async () => {
    await reject(auth, { nonce: NONCE });
  });

  it('rejects missing nonce', async () => {
    await reject(auth, { credential: AUTH.credential });
  });

  it('rejects accessors without invoking them', async () => {
    const getter = vi.fn(() => AUTH.credential);

    const body = { nonce: NONCE };

    Object.defineProperty(body, 'credential', {
      enumerable: true,
      get: getter,
    });

    await reject(auth, body);
    expect(getter).not.toHaveBeenCalled();
  });

  it('rejects inherited request fields', async () => {
    await reject(auth, Object.create(AUTH));
  });

  it('rejects nonenumerable request fields', async () => {
    const body = { ...AUTH };

    Object.defineProperty(body, 'credential', {
      enumerable: false,
    });

    await reject(auth, body);
  });

  it('rejects symbol fields', async () => {
    await reject(auth, {
      ...AUTH,
      [Symbol('unexpected')]: true,
    });
  });
});

describe('Google enrollment body validation', () => {

  describe('conditional enrollment full name', () => {
    const minimal = Object.freeze({
      token: TOKEN,
      username: ENROLLMENT.username,
    });

    it('accepts enrollment without a full name', async () => {
      const result = await enrollment.transform({ ...minimal });

      expect(result).toBeInstanceOf(GoogleEnrollmentDto);
      expect(result).toMatchObject(minimal);
      expect((result as GoogleEnrollmentDto).fullName).toBeUndefined();
    });

    it('accepts a null-prototype minimal request', async () => {
      const result = await enrollment.transform(
        Object.assign(Object.create(null), minimal),
      );

      expect(result).toBeInstanceOf(GoogleEnrollmentDto);
      expect(result).toMatchObject(minimal);
      expect((result as GoogleEnrollmentDto).fullName).toBeUndefined();
    });

    it.each([
      'AB',
      'Google Test User',
      '  Google Test User  ',
      'José Álvarez',
      'रोहित भोसले',
      '李小龍',
      '界'.repeat(100),
      '😀'.repeat(100),
    ])('accepts valid supplied fallback name %#', async (fullName) => {
      const result = await enrollment.transform({
        ...minimal,
        fullName,
      });

      expect(result).toBeInstanceOf(GoogleEnrollmentDto);
      expect(result).toMatchObject({
        ...minimal,
        fullName,
      });
    });

    it.each([
      undefined,
      null,
      '',
      ' ',
      'A',
      'A'.repeat(101),
      '界'.repeat(101),
      '😀'.repeat(101),
      'Invalid\nName',
      'Invalid\tName',
      'Invalid\u0000Name',
      '\uD800A',
      123,
      true,
      {},
      [],
    ])('rejects explicitly supplied invalid name %#', async (fullName) => {
      await reject(enrollment, {
        ...minimal,
        fullName,
      });
    });

    it.each([
      'email',
      'subject',
      'emailVerified',
      'userId',
      'browserBinding',
      'password',
      'credential',
      'refreshToken',
      '__proto__',
      'constructor',
    ])('rejects unexpected minimal-request field %s', async (field) => {
      await reject(enrollment, {
        ...minimal,
        [field]: 'unexpected',
      });
    });

    it.each([
      { username: ENROLLMENT.username },
      { token: TOKEN },
      { token: null, username: ENROLLMENT.username },
      { token: TOKEN, username: null },
      { token: TOKEN, username: 'ab' },
      { token: TOKEN + '=', username: ENROLLMENT.username },
    ])('rejects incomplete or invalid minimal request %#', async (body) => {
      await reject(enrollment, body);
    });

    it('rejects a full-name accessor without invoking it', async () => {
      const getter = vi.fn(() => ENROLLMENT.fullName);
      const body = { ...minimal };

      Object.defineProperty(body, 'fullName', {
        enumerable: true,
        get: getter,
      });

      await reject(enrollment, body);
      expect(getter).not.toHaveBeenCalled();
    });

    it('rejects a nonenumerable full name', async () => {
      const body = { ...minimal };

      Object.defineProperty(body, 'fullName', {
        enumerable: false,
        value: ENROLLMENT.fullName,
      });

      await reject(enrollment, body);
    });

    it('rejects inherited enrollment properties', async () => {
      await reject(
        enrollment,
        Object.assign(
          Object.create({ fullName: ENROLLMENT.fullName }),
          minimal,
        ),
      );
    });

    it('rejects symbol fields in a minimal request', async () => {
      await reject(enrollment, {
        ...minimal,
        [Symbol('unexpected')]: true,
      });
    });
  });

  it('accepts exactly the supported enrollment fields', async () => {
    const result = await enrollment.transform({
      ...ENROLLMENT,
    });

    expect(result).toBeInstanceOf(GoogleEnrollmentDto);
    expect(result).toEqual(ENROLLMENT);
  });

  it.each([
    '',
    'A'.repeat(42),
    'A'.repeat(44),
    'A'.repeat(42) + 'B',
    TOKEN + '=',
    null,
    123,
  ])('rejects invalid enrollment token %#', async (token) => {
    await reject(enrollment, {
      ...ENROLLMENT,
      token,
    });
  });

  it.each([
    '',
    ' ',
    'A',
    'A'.repeat(101),
    null,
    123,
    {},
  ])('rejects invalid full name %#', async (fullName) => {
    await reject(enrollment, {
      ...ENROLLMENT,
      fullName,
    });
  });

  it.each([
    '',
    'ab',
    'a'.repeat(21),
    'invalid username',
    'user@name',
    'user/name',
    null,
    123,
    {},
  ])('rejects invalid username %#', async (username) => {
    await reject(enrollment, {
      ...ENROLLMENT,
      username,
    });
  });

  it.each([
    'email',
    'emailVerified',
    'subject',
    'verifiedGoogleSubject',
    'userId',
    'browserBinding',
    'password',
    'credential',
    'refreshToken',
    '__proto__',
    'constructor',
  ])('rejects unexpected enrollment field %s', async (field) => {
    await reject(enrollment, {
      ...ENROLLMENT,
      [field]: 'unexpected',
    });
  });

  it.each([
    'token',
    'username',
  ] as const)('rejects missing field %s', async (field) => {
    const body: Partial<typeof ENROLLMENT> = {
      ...ENROLLMENT,
    };

    const incomplete = Object.fromEntries(
      Object.entries(body).filter(([key]) => key !== field),
    );

    await reject(enrollment, incomplete);
  });

  it('rejects accessors without invoking them', async () => {
    const getter = vi.fn(() => TOKEN);

    const body = {
      fullName: ENROLLMENT.fullName,
      username: ENROLLMENT.username,
    };

    Object.defineProperty(body, 'token', {
      enumerable: true,
      get: getter,
    });

    await reject(enrollment, body);
    expect(getter).not.toHaveBeenCalled();
  });

  it('rejects inherited enrollment fields', async () => {
    await reject(enrollment, Object.create(ENROLLMENT));
  });
});
