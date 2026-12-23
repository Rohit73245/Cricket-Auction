import { randomBytes } from 'node:crypto';

import { UnauthorizedException } from '@nestjs/common';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import type {
  VerifiedGoogleIdentity,
} from './google-credential.policy.js';

import {
  GoogleEnrollmentSecretService,
} from './google-enrollment-secret.service.js';

import {
  verifySyntheticGoogleIdentity,
} from './verified-google-identity.test-helper.js';

import {
  CoordinatedGoogleEnrollmentHandoffService,
} from './coordinated-google-enrollment-handoff.service.js';

function fixture() {
  const transaction = vi.fn();

  const secrets = new GoogleEnrollmentSecretService();

  const generate = vi.spyOn(secrets, 'generate');

  const service =
    new CoordinatedGoogleEnrollmentHandoffService(
      {
        $transaction: transaction,
      } as unknown as PrismaService,
      secrets,
    );

  return { service, transaction, generate };
}

function nonce(): string {
  return randomBytes(32).toString('base64url');
}

function proof(
  expectedKind: string = 'GOOGLE_LOGIN',
): OperationFenceProof {
  return {
    expectedKind,
  } as unknown as OperationFenceProof;
}

describe('Coordinated enrollment handoff authorization', () => {
  it.each([
    null,
    undefined,
    {},
    'identity',
    123,
    {
      subject: 'GoogleSubject123',
      email: 'example@gmail.com',
      fullName: 'Example User',
      emailOwnership: 'GOOGLE_AUTHORITATIVE',
    },
  ])('rejects untrusted identity evidence %#', async (identity) => {
    const f = fixture();

    await expect(
      f.service.handoff(
        nonce(),
        identity as VerifiedGoogleIdentity,
        proof(),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it('rejects copied verified identity evidence', async () => {
    const f = fixture();
    const challenge = nonce();

    const identity = await verifySyntheticGoogleIdentity(
      challenge,
      'GoogleSubject123',
    );

    await expect(
      f.service.handoff(
        challenge,
        { ...identity },
        proof(),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it('rejects verified identity bound to another nonce', async () => {
    const f = fixture();

    const identity = await verifySyntheticGoogleIdentity(
      nonce(),
      'GoogleSubject123',
    );

    await expect(
      f.service.handoff(
        nonce(),
        identity,
        proof(),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    '',
    'invalid-nonce',
    123,
  ])('rejects invalid nonce %#', async (invalidNonce) => {
    const f = fixture();

    const identity = await verifySyntheticGoogleIdentity(
      nonce(),
      'GoogleSubject123',
    );

    await expect(
      f.service.handoff(
        invalidNonce,
        identity,
        proof(),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_ENROLLMENT',
    'SESSION_RESTORE',
    'SESSION_REFRESH',
    'SESSION_LOGOUT',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ])('rejects operation kind %s', async (kind) => {
    const f = fixture();
    const challenge = nonce();

    const identity = await verifySyntheticGoogleIdentity(
      challenge,
      'GoogleSubject123',
    );

    await expect(
      f.service.handoff(
        challenge,
        identity,
        proof(kind),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    {},
  ])('rejects missing operation proof %#', async (invalidProof) => {
    const f = fixture();
    const challenge = nonce();

    const identity = await verifySyntheticGoogleIdentity(
      challenge,
      'GoogleSubject123',
    );

    await expect(
      f.service.handoff(
        challenge,
        identity,
        invalidProof as OperationFenceProof,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });
});
