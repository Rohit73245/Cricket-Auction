import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  assertFenceEligibility,
  beginLockedOperation,
  validateFenceProof,
} from './auth-operation-fencing.policy.js';

function fixture() {
  const credentials =
    new BrowserContextCredentialService();

  const browser = credentials.generate();
  const recovery = credentials.generate();

  const createdAt = new Date('2026-12-14T00:00:00.000Z');
  const expiresAt = new Date('2026-12-15T00:00:00.000Z');
  const now = new Date('2026-12-14T01:00:00.000Z');

  const context = {
    id: '11111111-1111-4111-8111-111111111111',
    cookieSlot: browser.cookieSlot,
    credentialHash: browser.credentialHash,
    status: 'ACTIVE' as const,
    revision: 1n,
    createdAt,
    expiresAt,
  };

  const operation = {
    id: '22222222-2222-4222-8222-222222222222',
    contextId: context.id,
    kind: 'EMAIL_LOGIN' as const,
    status: 'PREPARED' as const,
    recoveryTokenHash: recovery.credentialHash,
    recoveryCookieSlot: recovery.cookieSlot,
    expectedContextRevision: 1n,
    createdAt,
    expiresAt,
    credentialConfirmedAt: createdAt,
    processingDeadlineAt: null,
  };

  const proof = {
    context: {
      cookieSlot: browser.cookieSlot,
      credential: browser.credential,
      expectedRevision: 1n,
    },
    recoveryCookieSlot: recovery.cookieSlot,
    recoveryCredential: recovery.credential,
    expectedKind: 'EMAIL_LOGIN',
  };

  const deadline = new Date(now.getTime() + 5000);

  const query = vi.fn()
    .mockResolvedValueOnce([context])
    .mockResolvedValueOnce([operation])
    .mockResolvedValueOnce([{ now }]);

  const updateMany = vi.fn()
    .mockResolvedValue({ count: 1 });

  const tx = {
    $queryRaw: query,
    authOperation: { updateMany },
  } as unknown as Prisma.TransactionClient;

  return {
    credentials,
    context,
    operation,
    proof,
    now,
    deadline,
    query,
    updateMany,
    tx,
  };
}

describe('authentication operation fencing', () => {
  it('accepts a confirmed eligible operation', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      f.operation,
      f.proof,
      f.credentials,
      f.now,
    )).not.toThrow();
  });

  it.each([
    null,
    undefined,
    '',
    'invalid',
    'PASSWORD_RESET',
    'SESSION_RECOVERY',
  ])('rejects unsupported purpose %s', (kind) => {
    const f = fixture();

    expect(() => validateFenceProof(
      { ...f.proof, expectedKind: kind },
      f.credentials,
    )).toThrow();
  });

  it.each([
    -1n,
    0,
    '1',
    null,
    9223372036854775808n,
  ])('rejects invalid revision %s', (revision) => {
    const f = fixture();

    expect(() => validateFenceProof({
      ...f.proof,
      context: {
        ...f.proof.context,
        expectedRevision: revision,
      },
    }, f.credentials)).toThrow();
  });

  it.each([
    'PREPARED',
    'SUPERSEDED',
    'EXPIRED',
    'REVOKED',
  ] as const)('rejects context status %s', (status) => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      { ...f.context, status },
      f.operation,
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it.each([
    'PROCESSING',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'ACKNOWLEDGED',
    'FAILED',
    'CANCELLED',
    'RECOVERY_REQUIRED',
    'RECOVERED',
  ] as const)('rejects operation status %s', (status) => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      { ...f.operation, status },
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects a stale context revision', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      { ...f.context, revision: 2n },
      f.operation,
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects a stale operation revision', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      { ...f.operation, expectedContextRevision: 2n },
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects an unrelated context association', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      { ...f.operation, contextId: 'unrelated' },
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects a different operation purpose', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      { ...f.operation, kind: 'SESSION_REFRESH' },
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects an incorrect recovery credential', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      f.operation,
      {
        ...f.proof,
        recoveryCredential:
          f.credentials.generate().credential,
      },
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects an incorrect context credential', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      f.operation,
      {
        ...f.proof,
        context: {
          ...f.proof.context,
          credential:
            f.credentials.generate().credential,
        },
      },
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects an unconfirmed recovery credential', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      { ...f.operation, credentialConfirmedAt: null },
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects future confirmation', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      {
        ...f.operation,
        credentialConfirmedAt:
          new Date(f.now.getTime() + 1),
      },
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('rejects expiry at the exact boundary', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      f.operation,
      f.proof,
      f.credentials,
      f.operation.expiresAt,
    )).toThrow();
  });

  it('rejects an existing processing deadline', () => {
    const f = fixture();

    expect(() => assertFenceEligibility(
      f.context,
      {
        ...f.operation,
        processingDeadlineAt: f.deadline,
      },
      f.proof,
      f.credentials,
      f.now,
    )).toThrow();
  });

  it('locks context before operation and starts processing', async () => {
    const f = fixture();

    const result = await beginLockedOperation(
      f.tx,
      f.credentials,
      f.proof,
      f.deadline,
    );

    expect(f.query).toHaveBeenCalledTimes(3);

    expect(
      String(f.query.mock.calls[0][0]),
    ).toContain('AuthBrowserContext');

    expect(
      String(f.query.mock.calls[1][0]),
    ).toContain('AuthOperation');

    expect(f.updateMany).toHaveBeenCalledTimes(1);

    expect(f.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          status: 'PROCESSING',
          processingDeadlineAt: f.deadline,
        },
      }),
    );

    expect(result.operationId).toBe(f.operation.id);
    expect(result.contextId).toBe(f.context.id);
    expect(result.revision).toBe(1n);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('rejects an expired processing deadline', async () => {
    const f = fixture();

    await expect(beginLockedOperation(
      f.tx,
      f.credentials,
      f.proof,
      f.now,
    )).rejects.toThrow();

    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it('caps processing deadline at credential expiry', async () => {
    const f = fixture();

    const result = await beginLockedOperation(
      f.tx,
      f.credentials,
      f.proof,
      new Date(f.operation.expiresAt.getTime() + 1000),
    );

    expect(result.processingDeadlineAt)
      .toEqual(f.operation.expiresAt);
  });

  it('rejects a failed conditional update', async () => {
    const f = fixture();

    f.updateMany.mockResolvedValue({ count: 0 });

    await expect(beginLockedOperation(
      f.tx,
      f.credentials,
      f.proof,
      f.deadline,
    )).rejects.toThrow();
  });

  it('rejects an unexpected multiple-row update', async () => {
    const f = fixture();

    f.updateMany.mockResolvedValue({ count: 2 });

    await expect(beginLockedOperation(
      f.tx,
      f.credentials,
      f.proof,
      f.deadline,
    )).rejects.toThrow();
  });

  it('rejects missing context before operation access', async () => {
    const f = fixture();

    f.query.mockReset().mockResolvedValueOnce([]);

    await expect(beginLockedOperation(
      f.tx,
      f.credentials,
      f.proof,
      f.deadline,
    )).rejects.toThrow();

    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it('rejects missing operation without mutation', async () => {
    const f = fixture();

    f.query.mockReset()
      .mockResolvedValueOnce([f.context])
      .mockResolvedValueOnce([]);

    await expect(beginLockedOperation(
      f.tx,
      f.credentials,
      f.proof,
      f.deadline,
    )).rejects.toThrow();

    expect(f.updateMany).not.toHaveBeenCalled();
  });

  it('rejects invalid database time without mutation', async () => {
    const f = fixture();

    f.query.mockReset()
      .mockResolvedValueOnce([f.context])
      .mockResolvedValueOnce([f.operation])
      .mockResolvedValueOnce([]);

    await expect(beginLockedOperation(
      f.tx,
      f.credentials,
      f.proof,
      f.deadline,
    )).rejects.toThrow();

    expect(f.updateMany).not.toHaveBeenCalled();
  });
});
