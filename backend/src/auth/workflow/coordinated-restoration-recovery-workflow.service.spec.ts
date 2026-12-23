import {
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  CoordinatedRestorationRecoveryWorkflowService,
} from './coordinated-restoration-recovery-workflow.service.js';

import type {
  AuthSessionAcknowledgementService,
} from '../operation/auth-session-acknowledgement.service.js';

import type {
  AccessTokenService,
} from '../jwt/access-token.service.js';

import type {
  OperationFenceProof,
} from '../operation/auth-operation-fencing.policy.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

const ORIGINAL = '10000000-0000-4000-8000-000000000001';
const SUCCESSOR = '10000000-0000-4000-8000-000000000002';
const USER = '10000000-0000-4000-8000-000000000003';
const SESSION = '10000000-0000-4000-8000-000000000004';
const OTHER = '10000000-0000-4000-8000-000000000005';

function fixture() {
  const generator = new BrowserContextCredentialService();
  const context = generator.generate();
  const operation = generator.generate();
  const refresh = generator.generate();

  const proof: OperationFenceProof = {
    context: {
      cookieSlot: context.cookieSlot,
      credential: context.credential,
      expectedRevision: 3n,
    },
    recoveryCookieSlot: operation.cookieSlot,
    recoveryCredential: operation.credential,
    expectedKind: 'SESSION_RESTORE',
  };

  const predecessor = Object.freeze({
    operationId: ORIGINAL,
    userId: USER,
    sessionId: SESSION,
  });

  const now = Date.now();

  const metadata = {
    operationId: SUCCESSOR,
    userId: USER,
    sessionId: SESSION,
    contextRevision: 3n,
    contextExpiresAt: new Date(now + 86400000),
    sessionCreatedAt: new Date(now - 60000),
    sessionExpiresAt: new Date(
      now - 60000 + 30 * 86400000,
    ),
    refreshCookieSlot: refresh.cookieSlot,
    refreshGeneration: 1n,
  };

  const acknowledgement = {
    acknowledgeRestorationSuccessor:
      vi.fn().mockResolvedValue({
        acknowledged: true,
        outcome: 'SESSION',
      }),
    reconcileRestorationSuccessor:
      vi.fn().mockResolvedValue(metadata),
  };

  const accessTokens = {
    issue: vi.fn().mockResolvedValue({
      accessToken: 'synthetic-access-token',
      tokenType: 'Bearer',
      expiresIn: 900,
    }),
  };

  const service =
    new CoordinatedRestorationRecoveryWorkflowService(
      acknowledgement as unknown as
        AuthSessionAcknowledgementService,
      accessTokens as unknown as AccessTokenService,
    );

  const reader = vi.fn(() => refresh.credential);

  const recover = () => service.recover(
    proof, reader, predecessor, 1n,
  );

  return {
    service,
    acknowledgement,
    accessTokens,
    proof,
    predecessor,
    metadata,
    reader,
    recover,
  };
}

describe('Coordinated restoration recovery workflow', () => {
  it('issues access credentials only after exact reconciliation', async () => {
    const f = fixture();
    const result = await f.recover();

    expect(
      f.acknowledgement.acknowledgeRestorationSuccessor,
    ).toHaveBeenCalledWith(
      f.proof, f.reader, f.predecessor, 1n,
    );

    expect(
      f.acknowledgement.reconcileRestorationSuccessor,
    ).toHaveBeenCalledWith(
      f.proof, f.reader, f.predecessor, 1n,
    );

    expect(f.accessTokens.issue).toHaveBeenCalledWith({
      userId: USER,
      sessionId: SESSION,
    });

    expect(result).toMatchObject({
      operationId: SUCCESSOR,
      userId: USER,
      sessionId: SESSION,
      accessToken: 'synthetic-access-token',
      refreshGeneration: 1n,
      contextRevision: 3n,
      sessionExpiresAt:
        f.metadata.sessionExpiresAt.toISOString(),
    });

    expect(
      f.acknowledgement.acknowledgeRestorationSuccessor,
    ).toHaveBeenCalledTimes(1);

    expect(
      f.acknowledgement.reconcileRestorationSuccessor,
    ).toHaveBeenCalledTimes(2);

    const calls =
      f.acknowledgement.reconcileRestorationSuccessor
        .mock.invocationCallOrder;

    const signing =
      f.accessTokens.issue.mock.invocationCallOrder[0]!;

    expect(calls[0]!).toBeLessThan(signing);
    expect(calls[1]!).toBeGreaterThan(signing);

    expect(result).not.toHaveProperty('refreshToken');
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('rejects an invalid operation kind before mutation', async () => {
    const f = fixture();

    await expect(f.service.recover(
      { ...f.proof, expectedKind: 'EMAIL_LOGIN' },
      f.reader,
      f.predecessor,
      1n,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(
      f.acknowledgement.acknowledgeRestorationSuccessor,
    ).not.toHaveBeenCalled();

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('rejects an incorrect original revision', async () => {
    const f = fixture();

    await expect(f.service.recover(
      f.proof, f.reader, f.predecessor, 2n,
    )).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('does not sign after acknowledgement failure', async () => {
    const f = fixture();

    f.acknowledgement.acknowledgeRestorationSuccessor
      .mockRejectedValueOnce(new UnauthorizedException());

    await expect(f.recover())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(
      f.acknowledgement.reconcileRestorationSuccessor,
    ).not.toHaveBeenCalled();

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('rejects a revoked acknowledgement outcome', async () => {
    const f = fixture();

    f.acknowledgement.acknowledgeRestorationSuccessor
      .mockResolvedValueOnce({
        acknowledged: true,
        outcome: 'REVOKED',
      });

    await expect(f.recover())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('does not sign after reconciliation failure', async () => {
    const f = fixture();

    f.acknowledgement.reconcileRestorationSuccessor
      .mockRejectedValueOnce(new UnauthorizedException());

    await expect(f.recover())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it.each([
    { userId: OTHER },
    { sessionId: OTHER },
    { operationId: ORIGINAL },
    { contextRevision: 4n },
    { refreshGeneration: 0n },
    { refreshGeneration: 2n },
    { sessionExpiresAt: new Date(0) },
    { contextExpiresAt: new Date(0) },
  ])('rejects incorrect reconciled metadata %#', async changes => {
    const f = fixture();

    f.acknowledgement.reconcileRestorationSuccessor
      .mockResolvedValueOnce({
        ...f.metadata,
        ...changes,
      });

    await expect(f.recover())
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.accessTokens.issue).not.toHaveBeenCalled();
  });

  it('withholds signed credentials after authority loss', async () => {
    const f = fixture();

    f.acknowledgement.reconcileRestorationSuccessor
      .mockResolvedValueOnce(f.metadata)
      .mockRejectedValueOnce(new UnauthorizedException());

    await expect(f.recover())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.accessTokens.issue).toHaveBeenCalledTimes(1);

    expect(
      f.acknowledgement.acknowledgeRestorationSuccessor,
    ).toHaveBeenCalledTimes(1);

    expect(
      f.acknowledgement.reconcileRestorationSuccessor,
    ).toHaveBeenCalledTimes(2);
  });

  it.each([
    { operationId: OTHER },
    { userId: OTHER },
    { sessionId: OTHER },
    { contextRevision: 4n },
    { refreshGeneration: 2n },
    { refreshCookieSlot: 'different-slot' },
    { contextExpiresAt: new Date(0) },
    { sessionCreatedAt: new Date(0) },
    { sessionExpiresAt: new Date(0) },
  ])('rejects changed post-signing metadata %#', async changes => {
    const f = fixture();

    f.acknowledgement.reconcileRestorationSuccessor
      .mockResolvedValueOnce(f.metadata)
      .mockResolvedValueOnce({
        ...f.metadata,
        ...changes,
      });

    await expect(f.recover())
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('detects shared Date mutation during signing', async () => {
    const f = fixture();

    f.accessTokens.issue.mockImplementationOnce(async () => {
      f.metadata.sessionExpiresAt.setTime(
        f.metadata.sessionExpiresAt.getTime() + 1000,
      );

      return {
        accessToken: 'synthetic-access-token',
        tokenType: 'Bearer',
        expiresIn: 900,
      };
    });

    await expect(f.recover())
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('preserves immutable independent proof', async () => {
    const f = fixture();

    const original = {
      ...f.proof,
      context: { ...f.proof.context },
    };

    f.accessTokens.issue.mockImplementationOnce(async () => {
      Object.assign(f.proof.context, {
        expectedRevision: 99n,
      });

      return {
        accessToken: 'synthetic-access-token',
        tokenType: 'Bearer',
        expiresIn: 900,
      };
    });

    await f.recover();

    const calls =
      f.acknowledgement.reconcileRestorationSuccessor.mock.calls;

    const stable = calls[0]![0];

    expect(stable).toEqual(original);
    expect(stable).not.toBe(f.proof);
    expect(Object.isFrozen(stable)).toBe(true);
    expect(Object.isFrozen(stable.context)).toBe(true);
    expect(calls[1]![0]).toBe(stable);
  });

  it('preserves recoverability after signing failure', async () => {
    const f = fixture();

    f.accessTokens.issue.mockRejectedValueOnce(
      new Error('Signing unavailable'),
    );

    await expect(f.recover())
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(
      f.acknowledgement.reconcileRestorationSuccessor,
    ).toHaveBeenCalledTimes(1);

    const recovered = await f.recover();

    expect(recovered.sessionId).toBe(SESSION);
    expect(recovered.refreshGeneration).toBe(1n);
    expect(recovered).not.toHaveProperty('refreshToken');
  });
});
