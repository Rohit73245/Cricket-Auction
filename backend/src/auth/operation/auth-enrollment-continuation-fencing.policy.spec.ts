import { describe, expect, it } from 'vitest';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  assertEnrollmentContinuationEligibility,
} from './auth-enrollment-continuation-fencing.policy.js';

describe('Enrollment continuation fence authorization', () => {
  const credentials = new BrowserContextCredentialService();

  const now = new Date('2026-12-14T06:00:00.000Z');

  const contextId = '11111111-1111-4111-8111-111111111111';
  const operationId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';

  function fixture() {
    const browser = credentials.generate();
    const recovery = credentials.generate();

    const context = {
      id: contextId,
      cookieSlot: browser.cookieSlot,
      credentialHash: browser.credentialHash,
      status: 'ACTIVE' as const,
      revision: 0n,
      createdAt: new Date(now.getTime() - 120000),
      expiresAt: new Date(now.getTime() + 60000),
    };

    const operation = {
      id: operationId,
      contextId,
      kind: 'GOOGLE_ENROLLMENT' as const,
      status: 'ACCOUNT_COMMITTED' as const,
      recoveryTokenHash: recovery.credentialHash,
      recoveryCookieSlot: recovery.cookieSlot,
      expectedContextRevision: 0n,
      createdAt: new Date(now.getTime() - 60000),
      expiresAt: new Date(now.getTime() + 86340000),
      credentialConfirmedAt:
        new Date(now.getTime() - 2000),
      accountCommittedAt:
        new Date(now.getTime() - 1000),
      userId,
      sessionId: null,
      committedAt: null,
      acknowledgedAt: null,
      resolvedAt: null,
      processingDeadlineAt: null,
    };

    const proof = {
      context: {
        cookieSlot: browser.cookieSlot,
        credential: browser.credential,
        expectedRevision: 0n,
      },
      recoveryCookieSlot: recovery.cookieSlot,
      recoveryCredential: recovery.credential,
      expectedKind: 'GOOGLE_ENROLLMENT',
    };

    return { context, operation, proof };
  }

  it('accepts valid committed enrollment evidence', () => {
    const f = fixture();

    expect(() =>
      assertEnrollmentContinuationEligibility(
        f.context,
        f.operation,
        f.proof,
        credentials,
        now,
      ),
    ).not.toThrow();
  });

  it.each([
    ['wrong browser credential', 'browserCredential'],
    ['wrong browser slot', 'browserSlot'],
    ['wrong recovery credential', 'recoveryCredential'],
    ['wrong recovery slot', 'recoverySlot'],
    ['wrong expected operation kind', 'kind'],
  ] as const)(
    'rejects %s',
    (_label, field) => {
      const f = fixture();
      const unrelated = credentials.generate();

      const proof = {
        ...f.proof,
        context: { ...f.proof.context },
      };

      switch (field) {
        case 'browserCredential':
          proof.context.credential = unrelated.credential;
          break;
        case 'browserSlot':
          proof.context.cookieSlot = unrelated.cookieSlot;
          break;
        case 'recoveryCredential':
          proof.recoveryCredential = unrelated.credential;
          break;
        case 'recoverySlot':
          proof.recoveryCookieSlot = unrelated.cookieSlot;
          break;
        case 'kind':
          proof.expectedKind = 'GOOGLE_LOGIN';
          break;
      }

      expect(() =>
        assertEnrollmentContinuationEligibility(
          f.context,
          f.operation,
          proof,
          credentials,
          now,
        ),
      ).toThrow();
    },
  );

  it.each([
    ['unrelated context', { contextId: userId }],
    ['wrong operation kind', { kind: 'GOOGLE_LOGIN' }],
    ['prepared operation', { status: 'PREPARED' }],
    ['processing operation', { status: 'PROCESSING' }],
    ['already committed operation', { status: 'COMMITTED' }],
    ['recovery required', { status: 'RECOVERY_REQUIRED' }],
    ['stale revision', { expectedContextRevision: 1n }],
    ['missing user', { userId: null }],
    ['invalid user', { userId: 'invalid' }],
    ['existing session', { sessionId: userId }],
    ['missing account commitment', { accountCommittedAt: null }],
    ['future account commitment', {
      accountCommittedAt: new Date(now.getTime() + 1),
    }],
    ['account committed before confirmation', {
      accountCommittedAt: new Date(now.getTime() - 3000),
    }],
    ['missing confirmation', { credentialConfirmedAt: null }],
    ['expired operation', { expiresAt: now }],
    ['existing commitment', { committedAt: now }],
    ['acknowledged operation', { acknowledgedAt: now }],
    ['resolved operation', { resolvedAt: now }],
    ['persisted processing deadline', {
      processingDeadlineAt: now,
    }],
  ] as const)(
    'rejects %s',
    (_label, override) => {
      const f = fixture();

      expect(() =>
        assertEnrollmentContinuationEligibility(
          f.context,
          { ...f.operation, ...override },
          f.proof,
          credentials,
          now,
        ),
      ).toThrow();
    },
  );

  it('rejects expired browser context', () => {
    const f = fixture();

    expect(() =>
      assertEnrollmentContinuationEligibility(
        { ...f.context, expiresAt: now },
        f.operation,
        f.proof,
        credentials,
        now,
      ),
    ).toThrow();
  });

  it('rejects stale browser context revision', () => {
    const f = fixture();

    expect(() =>
      assertEnrollmentContinuationEligibility(
        { ...f.context, revision: 1n },
        f.operation,
        f.proof,
        credentials,
        now,
      ),
    ).toThrow();
  });
});
