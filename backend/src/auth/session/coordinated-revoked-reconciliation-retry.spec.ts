import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import type { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  CoordinatedRevocationService,
} from './coordinated-revocation.service.js';

import {
  lockSessionUser,
  lockAuthSession,
} from './session-transaction.policy.js';

import {
  executeLockedCoordinatedRevocation,
} from './coordinated-revocation-transaction.policy.js';

vi.mock('./session-transaction.policy.js', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('./session-transaction.policy.js')
  >();

  return {
    ...actual,
    configureSessionTransaction: vi.fn(),
    lockSessionUser: vi.fn(),
    lockAuthSession: vi.fn(),
  };
});

vi.mock('./coordinated-revocation-transaction.policy.js', () => ({
  executeLockedCoordinatedRevocation: vi.fn(),
}));

const identity = {
  userId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
};

const generated = new BrowserContextCredentialService().generate();

const proof = {
  cookieSlot: generated.cookieSlot,
  credential: generated.credential,
  expectedRevision: 7n,
};

const context = {
  id: '33333333-3333-4333-8333-333333333333',
  cookieSlot: generated.cookieSlot,
  credentialHash: generated.credentialHash,
  status: 'ACTIVE',
  revision: 8n,
  expiresAt: new Date('2030-01-01T00:00:00Z'),
};

const session = {
  id: identity.sessionId,
  userId: identity.userId,
  browserContextId: context.id,
  isContextAuthoritative: false,
  revokedAt: new Date('2026-12-21T12:07:33.907Z'),
};

const authorization = {
  kind: 'RESTRICTED_REVOKED_RECONCILIATION',
  refreshHash: 'a'.repeat(64),
  refreshCookieSlot: 'b'.repeat(64),
} as const;

function fixture(options: {
  revision?: bigint;
  operations?: unknown[];
  preparations?: unknown[];
  sessions?: unknown[];
  evidence?: unknown[];
} = {}) {
  const query = vi.fn()
    .mockResolvedValueOnce([{
      ...context,
      revision: options.revision ?? 8n,
    }])
    .mockResolvedValueOnce([{
      now: new Date('2026-12-21T12:10:00Z'),
    }])
    .mockResolvedValueOnce(options.operations ?? [])
    .mockResolvedValueOnce(options.preparations ?? [])
    .mockResolvedValueOnce(options.sessions ?? [session])
    .mockResolvedValueOnce(
      options.evidence ?? [{ id: identity.sessionId }],
    );

  const tx = { $queryRaw: query };

  const prisma = {
    $transaction: vi.fn(async (callback) => callback(tx)),
  } as unknown as PrismaService;

  return {
    query,
    tx,
    service: new CoordinatedRevocationService(prisma),
  };
}

describe('restricted revoked reconciliation lost response', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(lockSessionUser).mockResolvedValue(true);
    vi.mocked(lockAuthSession).mockResolvedValue(true);

    vi.mocked(executeLockedCoordinatedRevocation)
      .mockResolvedValue({ contextRevision: 8n });
  });

  it('confirms an exact committed authority release without mutation', async () => {
    const f = fixture();

    await expect(
      f.service.execute(identity, proof, authorization),
    ).resolves.toEqual({ contextRevision: 8n });

    expect(f.query).toHaveBeenCalledTimes(6);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('requires exact retained credentials in retry SQL', async () => {
    const f = fixture();

    await f.service.execute(identity, proof, authorization);

    const call = f.query.mock.calls[5];

    const sql = call[0].join(' ').replace(/\s+/g, ' ');

    for (const predicate of [
      's."refreshTokenHash" =',
      's."refreshCookieSlot" =',
      's."revokedAt" IS NOT NULL',
      's."revokedAt" =',
      's."isContextAuthoritative" = FALSE',
      's."authorityReleasedAtRevision" =',
      's."expiresAt" > timing.now',
      'c."expiresAt" > timing.now',
      'NOT EXISTS',
    ]) {
      expect(sql).toContain(predicate);
    }

    expect(call).toContain(authorization.refreshHash);
    expect(call).toContain(authorization.refreshCookieSlot);
    expect(call).toContain(session.revokedAt);

    expect(sql).not.toMatch(/\bUPDATE\b|\bINSERT\b|\bDELETE\b/);
    expect(sql).not.toContain('AuthRefreshTokenHistory');
  });

  it.each([
    { evidence: [] },
    { evidence: [{ id: context.id }] },
    {
      evidence: [
        { id: identity.sessionId },
        { id: identity.sessionId },
      ],
    },
  ])('rejects missing, mismatched or ambiguous release evidence', async (options) => {
    const f = fixture(options);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('rejects a newer context revision', async () => {
    const f = fixture({ revision: 9n });

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('does not bypass unresolved authentication operations', async () => {
    const f = fixture({
      operations: [{ id: 'pending-operation' }],
    });

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(lockSessionUser).not.toHaveBeenCalled();
  });

  it('does not bypass unresolved preparation requests', async () => {
    const f = fixture({
      preparations: [{ requestId: 'pending-preparation' }],
    });

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(lockSessionUser).not.toHaveBeenCalled();
  });

  it.each([
    { refreshHash: 'invalid' },
    { refreshCookieSlot: 'invalid' },
  ])('rejects malformed retained credentials before database access', async (change) => {
    const f = fixture();

    await expect(
      f.service.execute(
        identity,
        proof,
        { ...authorization, ...change },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).not.toHaveBeenCalled();
  });

  it('rejects retained authority at an advanced context revision', async () => {
    const f = fixture({
      sessions: [{
        ...session,
        isContextAuthoritative: true,
      }],
    });

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(executeLockedCoordinatedRevocation)
      .not.toHaveBeenCalled();
  });

  it('delegates initial release to the verified transaction policy', async () => {
    const authoritativeRevoked = {
      ...session,
      isContextAuthoritative: true,
    };

    const f = fixture({
      revision: 7n,
      sessions: [authoritativeRevoked],
    });

    await expect(
      f.service.execute(identity, proof, authorization),
    ).resolves.toEqual({ contextRevision: 8n });

    expect(executeLockedCoordinatedRevocation)
      .toHaveBeenCalledTimes(1);
  });
});
