import {
  ConflictException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, it, expect, vi } from 'vitest';
import type { PrismaService } from '../../prisma.service.js';
import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';
import { CoordinatedSessionInspectionService } from './coordinated-session-inspection.service.js';

const now = new Date('2026-12-20T06:00:00.000Z');
const expiry = new Date('2027-01-20T06:00:00.000Z');

const identity = {
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
  expiresAt: Math.floor(expiry.getTime() / 1000),
};

const generated = new BrowserContextCredentialService().generate();

const proof = {
  cookieSlot: generated.cookieSlot,
  credential: generated.credential,
  expectedRevision: 7n,
};

const context = {
  id: '30000000-0000-4000-8000-000000000003',
  cookieSlot: generated.cookieSlot,
  credentialHash: generated.credentialHash,
  status: 'ACTIVE',
  revision: 7n,
  expiresAt: expiry,
};

const session = {
  id: identity.sessionId,
  userId: identity.userId,
  browserContextId: context.id,
  isContextAuthoritative: true,
  authorityReleasedAtRevision: null as bigint | null,
  revokedAt: null as Date | null,
  expiresAt: expiry,
};

function fixture(
  options: {
    context?: Partial<typeof context>;
    session?: Partial<typeof session>;
    unresolved?: unknown[];
    preparations?: unknown[];
    commitFailure?: boolean;
  } = {},
) {
  const query = vi
    .fn()
    .mockResolvedValueOnce([{ ...context, ...options.context }])
    .mockResolvedValueOnce(options.unresolved ?? [])
    .mockResolvedValueOnce(options.preparations ?? [])
    .mockResolvedValueOnce([{ id: identity.userId }])
    .mockResolvedValueOnce([{ id: identity.sessionId }])
    .mockResolvedValueOnce([{ now }])
    .mockResolvedValueOnce([{ ...session, ...options.session }]);

  const tx = {
    $queryRaw: query,
    $executeRaw: vi.fn().mockResolvedValue(0),
  };

  const transaction = vi.fn(
    async (callback: (client: typeof tx) => Promise<unknown>) => {
      const result = await callback(tx);

      if (options.commitFailure) {
        throw new Error('Synthetic transaction failure');
      }

      return result;
    },
  );

  const prisma = { $transaction: transaction } as unknown as PrismaService;

  return {
    service: new CoordinatedSessionInspectionService(prisma),
    tx,
    query,
    transaction,
  };
}

describe('Coordinated read-only session inspection', () => {
  it('confirms an exact active authoritative session', async () => {
    const f = fixture();

    await expect(f.service.inspect(identity, proof)).resolves.toEqual({
      status: 'ACTIVE',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: 7n,
    });

    expect(f.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(String(f.tx.$executeRaw.mock.calls[0][0])).toContain(
      'SET LOCAL lock_timeout',
    );

    for (const call of f.query.mock.calls) {
      const sql = String(call[0]);
      expect(sql).not.toMatch(/\b(?:INSERT INTO|UPDATE SET|DELETE FROM)\b/i);
    }
  });

  it('confirms only an exactly released revoked session', async () => {
    const f = fixture({
      session: {
        revokedAt: now,
        isContextAuthoritative: false,
        authorityReleasedAtRevision: 6n,
      },
    });

    await expect(f.service.inspect(identity, proof)).resolves.toMatchObject({
      status: 'REVOKED',
      sessionId: identity.sessionId,
      contextRevision: 7n,
    });
  });

  it('rejects an incorrect context revision', async () => {
    const f = fixture({ context: { revision: 8n } });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects an incorrect context credential hash', async () => {
    const f = fixture({
      context: { credentialHash: '0'.repeat(64) },
    });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects an inactive browser context', async () => {
    const f = fixture({ context: { status: 'REVOKED' } });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects an unresolved authentication operation', async () => {
    const f = fixture({ unresolved: [{ id: 'unresolved' }] });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects an unresolved preparation request', async () => {
    const f = fixture({ preparations: [{ requestId: 'pending' }] });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects an unrelated browser context session', async () => {
    const f = fixture({
      session: {
        browserContextId: '40000000-0000-4000-8000-000000000004',
      },
    });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects expired signed identity during inspection', async () => {
    const f = fixture();

    await expect(
      f.service.inspect(
        {
          ...identity,
          expiresAt: Math.floor(now.getTime() / 1000),
        },
        proof,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects expired active sessions', async () => {
    const f = fixture({ session: { expiresAt: now } });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('does not confirm an unrevoked non-authoritative session', async () => {
    const f = fixture({
      session: { isContextAuthoritative: false },
    });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('identifies revoked authority requiring reconciliation without mutation', async () => {
    const f = fixture({ session: { revokedAt: now } });

    await expect(f.service.inspect(identity, proof)).resolves.toEqual({
      status: 'REVOKED_RECONCILIATION_REQUIRED',
      userId: identity.userId,
      sessionId: identity.sessionId,
      contextRevision: 7n,
    });

    expect(f.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(String(f.tx.$executeRaw.mock.calls[0][0])).toContain(
      'SET LOCAL lock_timeout',
    );
  });

  it('rejects contradictory retained and released authority', async () => {
    const f = fixture({
      session: {
        revokedAt: now,
        isContextAuthoritative: true,
        authorityReleasedAtRevision: 6n,
      },
    });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects a future revocation timestamp', async () => {
    const f = fixture({
      session: {
        revokedAt: new Date(now.getTime() + 1000),
      },
    });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects released authority without release evidence', async () => {
    const f = fixture({
      session: {
        revokedAt: now,
        isContextAuthoritative: false,
        authorityReleasedAtRevision: null,
      },
    });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('preserves unresolved operation restrictions for revoked authority', async () => {
    const f = fixture({
      session: { revokedAt: now },
      unresolved: [{ id: 'unresolved' }],
    });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects a future authority-release revision', async () => {
    const f = fixture({
      session: {
        revokedAt: now,
        isContextAuthoritative: false,
        authorityReleasedAtRevision: 8n,
      },
    });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('fails closed when the transaction cannot complete', async () => {
    const f = fixture({ commitFailure: true });

    await expect(f.service.inspect(identity, proof)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
