import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  afterEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  CoordinatedSessionInspectionService,
} from './coordinated-session-inspection.service.js';

vi.mock('./session-transaction.policy.js', async (load) => {
  const actual = await load<
    typeof import('./session-transaction.policy.js')
  >();

  return {
    ...actual,
    configureSessionTransaction: vi.fn().mockResolvedValue(undefined),
    lockSessionUser: vi.fn().mockResolvedValue(true),
    lockAuthSession: vi.fn().mockResolvedValue(true),
  };
});

const now = new Date('2026-12-21T12:00:00.000Z');

const expiresAt = new Date('2027-01-01T00:00:00.000Z');

const identity = {
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
  expiresAt: Math.floor(now.getTime() / 1000) - 60,
};

const context = {
  id: '30000000-0000-4000-8000-000000000003',
  cookieSlot: 'a'.repeat(64),
  credentialHash: 'd'.repeat(64),
  status: 'ACTIVE',
  revision: 7n,
  expiresAt,
};

const proof = {
  cookieSlot: context.cookieSlot,
  credential: 'synthetic-context-proof',
  expectedRevision: context.revision,
};

const restricted = {
  refreshHash: 'c'.repeat(64),
  refreshCookieSlot: 'b'.repeat(64),
};

const session = {
  id: identity.sessionId,
  userId: identity.userId,
  browserContextId: context.id,
  isContextAuthoritative: true,
  authorityReleasedAtRevision: null,
  revokedAt: new Date('2026-12-21T11:59:00.000Z'),
  expiresAt,
};

const verifiedRow = {
  sessionId: identity.sessionId,
  userId: identity.userId,
  contextId: context.id,
  revision: context.revision,
  refreshGeneration: 1n,
  refreshCookieSlot: restricted.refreshCookieSlot,
};

function fixture() {
  vi.spyOn(
    BrowserContextCredentialService.prototype,
    'isValidCookieSlot',
  ).mockReturnValue(true);

  vi.spyOn(
    BrowserContextCredentialService.prototype,
    'isValidCredential',
  ).mockReturnValue(true);

  vi.spyOn(
    BrowserContextCredentialService.prototype,
    'matchesCredential',
  ).mockReturnValue(true);

  const rows: unknown[][] = [
    [context],
    [],
    [],
    [{ now }],
    [session],
    [verifiedRow],
  ];

  const query = vi.fn().mockImplementation(async () => {
    const result = rows.shift();

    if (!result) {
      throw new Error('Unexpected database query');
    }

    return result;
  });

  const tx = {
    $queryRaw: query,
    $executeRaw: vi.fn(),
  };

  const prisma = {
    $transaction: vi.fn().mockImplementation(
      async (callback: (value: typeof tx) => unknown) =>
        callback(tx),
    ),
  };

  const service = new CoordinatedSessionInspectionService(
    prisma as unknown as PrismaService,
  );

  return { service, rows, tx, query, prisma };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('restricted expired-session inspection', () => {
  it('reports exactly verified revoked authority without mutation', async () => {
    const f = fixture();

    await expect(
      f.service.inspectExpired(identity, proof, restricted),
    ).resolves.toEqual({
      status: 'REVOKED_RECONCILIATION_REQUIRED',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: 7n,
    });

    expect(f.query).toHaveBeenCalledTimes(6);

    expect(f.query.mock.calls[5]).toContain(
      restricted.refreshHash,
    );

    expect(f.query.mock.calls[5]).toContain(
      restricted.refreshCookieSlot,
    );

    expect(f.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('does not expose an active session through restricted inspection', async () => {
    const f = fixture();

    f.rows[4] = [{ ...session, revokedAt: null }];

    await expect(
      f.service.inspectExpired(identity, proof, restricted),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(5);
    expect(f.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('rejects already released authority', async () => {
    const f = fixture();

    f.rows[4] = [{
      ...session,
      isContextAuthoritative: false,
      authorityReleasedAtRevision: 7n,
    }];

    await expect(
      f.service.inspectExpired(identity, proof, restricted),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects an unexpired access token in the restricted path', async () => {
    const f = fixture();

    await expect(
      f.service.inspectExpired(
        {
          ...identity,
          expiresAt: Math.floor(now.getTime() / 1000) + 60,
        },
        proof,
        restricted,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('preserves unresolved-operation protection', async () => {
    const f = fixture();

    f.rows[1] = [{ id: 'pending-operation' }];

    await expect(
      f.service.inspectExpired(identity, proof, restricted),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('preserves unresolved-preparation protection', async () => {
    const f = fixture();

    f.rows[2] = [{ requestId: 'pending-preparation' }];

    await expect(
      f.service.inspectExpired(identity, proof, restricted),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a mismatched context revision', async () => {
    const f = fixture();

    await expect(
      f.service.inspectExpired(
        identity,
        { ...proof, expectedRevision: 6n },
        restricted,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects missing retained refresh proof', async () => {
    const f = fixture();

    f.rows[5] = [];

    await expect(
      f.service.inspectExpired(identity, proof, restricted),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a mismatched retained refresh slot', async () => {
    const f = fixture();

    f.rows[5] = [{
      ...verifiedRow,
      refreshCookieSlot: 'e'.repeat(64),
    }];

    await expect(
      f.service.inspectExpired(identity, proof, restricted),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects malformed refresh hashes before database access', async () => {
    const f = fixture();

    await expect(
      f.service.inspectExpired(
        identity,
        proof,
        { ...restricted, refreshHash: 'invalid' },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a session belonging to a different context', async () => {
    const f = fixture();

    f.rows[4] = [{ ...session, browserContextId: null }];

    await expect(
      f.service.inspectExpired(identity, proof, restricted),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
