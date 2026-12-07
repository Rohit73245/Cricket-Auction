import {
  describe,
  expect,
  it,
  expectTypeOf,
} from 'vitest';

import {
  PARTICIPANT_IDENTITY_SELECT,
  OWN_ACCOUNT_SELECT,
  AUTHENTICATION_ACCOUNT_SELECT,
  toParticipantIdentityResponse,
  toOwnAccountResponse,
  type ParticipantIdentityRecord,
  type OwnAccountRecord,
  type AuthenticationAccountRecord,
} from './account-selection.policy.js';

const CREATED_AT = new Date(
  '2026-12-01T10:00:00.000Z',
);

const UPDATED_AT = new Date(
  '2026-12-02T11:00:00.000Z',
);

const VERIFIED_AT = new Date(
  '2026-12-02T10:00:00.000Z',
);

const ACCOUNT = {
  id: '12345678-1234-4234-8234-123456789012',
  fullName: 'Synthetic Account',
  username: 'SyntheticUser',
  usernameNormalized: 'syntheticuser',
  email: 'synthetic@example.com',
  passwordHash: 'SYNTHETIC_HASH_NOT_A_REAL_CREDENTIAL',
  emailVerifiedAt: VERIFIED_AT,
  createdAt: CREATED_AT,
  updatedAt: UPDATED_AT,
  password: 'SYNTHETIC_PASSWORD',
  confirmPassword: 'SYNTHETIC_CONFIRMATION',
  refreshToken: 'SYNTHETIC_REFRESH_TOKEN',
  sessions: [
    { refreshTokenHash: 'SYNTHETIC_SESSION_HASH' },
  ],
  identities: [
    { providerUserId: 'SYNTHETIC_PROVIDER_ID' },
  ],
  authTokens: [
    { tokenHash: 'SYNTHETIC_AUTH_TOKEN_HASH' },
  ],
  isAdmin: true,
  role: 'ADMIN',
};

describe('Account field selection', () => {
  it('selects only minimal participant identity fields', () => {
    expect(PARTICIPANT_IDENTITY_SELECT).toEqual({
      id: true,
      username: true,
    });
  });

  it('selects only approved own-account fields', () => {
    expect(OWN_ACCOUNT_SELECT).toEqual({
      id: true,
      fullName: true,
      username: true,
      email: true,
      emailVerifiedAt: true,
      createdAt: true,
      updatedAt: true,
    });
  });

  it('selects only necessary authentication fields', () => {
    expect(AUTHENTICATION_ACCOUNT_SELECT).toEqual({
      id: true,
      passwordHash: true,
      emailVerifiedAt: true,
    });
  });

  it.each([
    PARTICIPANT_IDENTITY_SELECT,
    OWN_ACCOUNT_SELECT,
    AUTHENTICATION_ACCOUNT_SELECT,
  ])('freezes every selection object', selection => {
    expect(Object.isFrozen(selection)).toBe(true);
  });

  it.each([
    'passwordHash',
    'usernameNormalized',
    'sessions',
    'identities',
    'authTokens',
    '_count',
  ])('excludes %s from non-authentication selections', field => {
    expect(PARTICIPANT_IDENTITY_SELECT)
      .not.toHaveProperty(field);

    expect(OWN_ACCOUNT_SELECT)
      .not.toHaveProperty(field);
  });

  it.each([
    'fullName',
    'email',
    'emailVerifiedAt',
    'createdAt',
    'updatedAt',
  ])('excludes private field %s from participant identity', field => {
    expect(PARTICIPANT_IDENTITY_SELECT)
      .not.toHaveProperty(field);
  });

  it('does not select related authentication records', () => {
    for (const field of [
      'sessions',
      'identities',
      'authTokens',
      '_count',
    ]) {
      expect(AUTHENTICATION_ACCOUNT_SELECT)
        .not.toHaveProperty(field);
    }
  });

  it('derives the correct participant record type', () => {
    expectTypeOf<ParticipantIdentityRecord>()
      .toEqualTypeOf<{
        id: string;
        username: string;
      }>();
  });

  it('derives the correct own-account record type', () => {
    expectTypeOf<OwnAccountRecord>()
      .toEqualTypeOf<{
        id: string;
        fullName: string;
        username: string;
        email: string;
        emailVerifiedAt: Date | null;
        createdAt: Date;
        updatedAt: Date;
      }>();
  });

  it('derives a nullable authentication password hash', () => {
    expectTypeOf<AuthenticationAccountRecord>()
      .toEqualTypeOf<{
        id: string;
        passwordHash: string | null;
        emailVerifiedAt: Date | null;
      }>();
  });
});

describe('Account response mapping', () => {
  it('maps only participant identity fields', () => {
    expect(toParticipantIdentityResponse(ACCOUNT))
      .toEqual({
        id: ACCOUNT.id,
        username: ACCOUNT.username,
      });
  });

  it('maps only approved own-account fields', () => {
    expect(toOwnAccountResponse(ACCOUNT))
      .toEqual({
        id: ACCOUNT.id,
        fullName: ACCOUNT.fullName,
        username: ACCOUNT.username,
        email: ACCOUNT.email,
        emailVerified: true,
        createdAt: CREATED_AT.toISOString(),
        updatedAt: UPDATED_AT.toISOString(),
      });
  });

  it('maps unverified accounts correctly', () => {
    const result = toOwnAccountResponse({
      ...ACCOUNT,
      emailVerifiedAt: null,
    });

    expect(result.emailVerified).toBe(false);
  });

  it('preserves the display username case', () => {
    expect(toOwnAccountResponse(ACCOUNT).username)
      .toBe('SyntheticUser');

    expect(toParticipantIdentityResponse(ACCOUNT).username)
      .toBe('SyntheticUser');
  });

  it('does not expose the verification timestamp', () => {
    const result = toOwnAccountResponse(ACCOUNT);

    expect(result).not.toHaveProperty('emailVerifiedAt');

    expect(JSON.stringify(result))
      .not.toContain(VERIFIED_AT.toISOString());
  });

  it('returns timestamps as ISO strings', () => {
    const result = toOwnAccountResponse(ACCOUNT);

    expect(typeof result.createdAt).toBe('string');
    expect(typeof result.updatedAt).toBe('string');

    expect(result.createdAt)
      .toBe('2026-12-01T10:00:00.000Z');

    expect(result.updatedAt)
      .toBe('2026-12-02T11:00:00.000Z');
  });

  it.each([
    'password',
    'confirmPassword',
    'passwordHash',
    'usernameNormalized',
    'refreshToken',
    'sessions',
    'identities',
    'authTokens',
    'isAdmin',
    'role',
  ])('never maps unexpected or sensitive field %s', field => {
    expect(toParticipantIdentityResponse(ACCOUNT))
      .not.toHaveProperty(field);

    expect(toOwnAccountResponse(ACCOUNT))
      .not.toHaveProperty(field);
  });

  it('does not serialize synthetic credential values', () => {
    const responses = JSON.stringify([
      toParticipantIdentityResponse(ACCOUNT),
      toOwnAccountResponse(ACCOUNT),
    ]);

    for (const value of [
      ACCOUNT.passwordHash,
      ACCOUNT.password,
      ACCOUNT.confirmPassword,
      ACCOUNT.refreshToken,
      ACCOUNT.sessions[0].refreshTokenHash,
      ACCOUNT.identities[0].providerUserId,
      ACCOUNT.authTokens[0].tokenHash,
    ]) {
      expect(responses).not.toContain(value);
    }
  });

  it('does not serialize private participant information', () => {
    const result = JSON.stringify(
      toParticipantIdentityResponse(ACCOUNT),
    );

    expect(result).not.toContain(ACCOUNT.email);
    expect(result).not.toContain(ACCOUNT.fullName);
    expect(result).not.toContain(CREATED_AT.toISOString());
    expect(result).not.toContain(UPDATED_AT.toISOString());
  });

  it('freezes both response objects', () => {
    expect(Object.isFrozen(
      toParticipantIdentityResponse(ACCOUNT),
    )).toBe(true);

    expect(Object.isFrozen(
      toOwnAccountResponse(ACCOUNT),
    )).toBe(true);
  });

  it('does not mutate the source account record', () => {
    const before = JSON.stringify(ACCOUNT);

    toParticipantIdentityResponse(ACCOUNT);
    toOwnAccountResponse(ACCOUNT);

    expect(JSON.stringify(ACCOUNT)).toBe(before);
  });

  it('returns new response objects on every invocation', () => {
    expect(toOwnAccountResponse(ACCOUNT))
      .not.toBe(toOwnAccountResponse(ACCOUNT));

    expect(toParticipantIdentityResponse(ACCOUNT))
      .not.toBe(toParticipantIdentityResponse(ACCOUNT));
  });

  it('does not retain references to mutable Date objects', () => {
    const createdAt = new Date(CREATED_AT);

    const result = toOwnAccountResponse({
      ...ACCOUNT,
      createdAt,
    });

    createdAt.setUTCFullYear(2030);

    expect(result.createdAt)
      .toBe('2026-12-01T10:00:00.000Z');
  });

  it('supports accounts without a local password', () => {
    const result = toOwnAccountResponse({
      ...ACCOUNT,
      passwordHash: null,
    } as OwnAccountRecord);

    expect(result.id).toBe(ACCOUNT.id);
    expect(result).not.toHaveProperty('passwordHash');
  });
});
