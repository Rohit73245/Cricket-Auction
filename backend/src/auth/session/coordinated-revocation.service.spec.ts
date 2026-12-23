import {
  ConflictException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { PrismaService } from '../../prisma.service.js';

import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';

import { CoordinatedRevocationService } from './coordinated-revocation.service.js';

import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

import { executeLockedCoordinatedRevocation } from './coordinated-revocation-transaction.policy.js';

vi.mock('./session-transaction.policy.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./session-transaction.policy.js')>();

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
  userId: '10000000-0000-4000-8000-000000000001',
  sessionId: '20000000-0000-4000-8000-000000000002',
};

const credentials = new BrowserContextCredentialService();

const generated = credentials.generate();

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
  expiresAt: new Date('2030-01-01T00:00:00.000Z'),
};

const session = {
  id: identity.sessionId,
  userId: identity.userId,
  browserContextId: context.id,
  isContextAuthoritative: true,
  revokedAt: null,
};

const authorization = {
  kind: 'VERIFIED_ACCESS',
} as const;

function fixture(
  contexts: unknown = [context],
  sessions: unknown = [session],
  commitFailure = false,
  clocks: unknown = [{ now: new Date('2026-12-19T00:00:00.000Z') }],
  unresolved: unknown = [],
) {
  const query = vi
    .fn()
    .mockResolvedValueOnce(contexts)
    .mockResolvedValueOnce(clocks)
    .mockResolvedValueOnce(unresolved)
    .mockResolvedValueOnce(sessions);

  const tx = { $queryRaw: query };

  const transaction = vi.fn(
    async (
      callback: (client: typeof tx) => Promise<unknown>,
      _options: unknown,
    ) => {
      const result = await callback(tx);

      if (commitFailure) {
        throw new Error('Synthetic commit failure');
      }

      return result;
    },
  );

  const prisma = {
    $transaction: transaction,
  } as unknown as PrismaService;

  return {
    tx,
    query,
    transaction,
    service: new CoordinatedRevocationService(prisma),
  };
}

beforeEach(() => {
  vi.resetAllMocks();

  vi.mocked(lockSessionUser).mockResolvedValue(true);
  vi.mocked(lockAuthSession).mockResolvedValue(true);

  vi.mocked(executeLockedCoordinatedRevocation).mockResolvedValue(
    Object.freeze({ contextRevision: 8n }),
  );
});

describe('durable exact-session reconciliation retry', () => {
  const reconciliation = {
    kind: 'VERIFIED_RECONCILIATION',
  } as const;

  const releasedSession = {
    ...session,
    isContextAuthoritative: false,
    revokedAt: new Date('2026-12-18T23:59:00.000Z'),
  };

  const advancedContext = {
    ...context,
    revision: 8n,
  };

  it('returns the persisted exact-session release without repeating mutation', async () => {
    const f = fixture([advancedContext], [releasedSession]);

    f.query.mockResolvedValueOnce([{ id: identity.sessionId }]);

    await expect(
      f.service.execute(identity, proof, reconciliation),
    ).resolves.toEqual({ contextRevision: 8n });

    expect(f.query).toHaveBeenCalledTimes(5);

    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();

    expect(lockSessionUser).toHaveBeenCalledWith(f.tx, identity.userId);

    expect(lockAuthSession).toHaveBeenCalledWith(
      f.tx,
      identity.userId,
      identity.sessionId,
    );
  });

  it('requires exact durable release evidence in the locked SQL query', async () => {
    const f = fixture([advancedContext], [releasedSession]);

    f.query.mockResolvedValueOnce([{ id: identity.sessionId }]);

    await f.service.execute(identity, proof, reconciliation);

    const call = f.query.mock.calls[4]!;
    const sql = call[0].join(' ');
    const values = call.slice(1);

    for (const predicate of [
      's.id =',
      's."userId" =',
      'c.id =',
      "c.status = 'ACTIVE'",
      'c.revision =',
      'c."expiresAt" > timing.now',
      's."revokedAt" IS NOT NULL',
      's."revokedAt" <= timing.now',
      's."isContextAuthoritative" = FALSE',
      's."authorityReleasedAtRevision" =',
      'NOT EXISTS',
      'other."browserContextId" = c.id',
      'other."isContextAuthoritative" = TRUE',
    ]) {
      expect(sql).toContain(predicate);
    }

    expect(values).toEqual([
      identity.sessionId,
      identity.userId,
      context.id,
      8n,
      8n,
    ]);

    expect(sql).not.toMatch(/UPDATE|INSERT|DELETE/i);

    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [] },
    {
      rows: [{ id: '40000000-0000-4000-8000-000000000004' }],
    },
    {
      rows: [{ id: identity.sessionId }, { id: identity.sessionId }],
    },
  ])(
    'rejects absent or ambiguous persisted release evidence %#',
    async ({ rows }) => {
      const f = fixture([advancedContext], [releasedSession]);

      f.query.mockResolvedValueOnce(rows);

      await expect(
        f.service.execute(identity, proof, reconciliation),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
    },
  );

  it('rejects a context advanced beyond the exact retry revision', async () => {
    const f = fixture([{ ...context, revision: 9n }], [releasedSession]);

    await expect(
      f.service.execute(identity, proof, reconciliation),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(lockSessionUser).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it('rejects retry while an unresolved operation exists', async () => {
    const f = fixture(
      [advancedContext],
      [releasedSession],
      false,
      [{ now: new Date('2026-12-19T00:00:00.000Z') }],
      [{ id: '40000000-0000-4000-8000-000000000004' }],
    );

    await expect(
      f.service.execute(identity, proof, reconciliation),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(lockSessionUser).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it('does not grant retry behavior to ordinary logout authorization', async () => {
    const f = fixture([advancedContext], [releasedSession]);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it('does not report retry success after transaction failure', async () => {
    const f = fixture([advancedContext], [releasedSession], true);

    f.query.mockResolvedValueOnce([{ id: identity.sessionId }]);

    await expect(
      f.service.execute(identity, proof, reconciliation),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it('fails closed when persisted evidence cannot be queried', async () => {
    const f = fixture([advancedContext], [releasedSession]);

    f.query.mockRejectedValueOnce(
      new Error('Synthetic evidence query failure'),
    );

    await expect(
      f.service.execute(identity, proof, reconciliation),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });
});

describe('coordinated revocation transaction wrapper', () => {
  it('returns the committed exact-session outcome', async () => {
    const f = fixture();

    await expect(
      f.service.execute(identity, proof, authorization),
    ).resolves.toEqual({ contextRevision: 8n });

    expect(f.transaction).toHaveBeenCalledTimes(1);

    expect(f.transaction.mock.calls[0]?.[1]).toEqual(
      SESSION_TRANSACTION_OPTIONS,
    );

    expect(configureSessionTransaction).toHaveBeenCalledWith(f.tx);

    expect(lockSessionUser).toHaveBeenCalledWith(f.tx, identity.userId);

    expect(lockAuthSession).toHaveBeenCalledWith(
      f.tx,
      identity.userId,
      identity.sessionId,
    );

    expect(executeLockedCoordinatedRevocation).toHaveBeenCalledWith(
      f.tx,
      identity,
      context,
      session,
      7n,
      authorization,
    );
  });

  it('acquires locks in the required global order', async () => {
    const f = fixture();

    await f.service.execute(identity, proof, authorization);

    const order = [
      vi.mocked(configureSessionTransaction).mock.invocationCallOrder[0]!,
      f.query.mock.invocationCallOrder[0]!,
      f.query.mock.invocationCallOrder[1]!,
      f.query.mock.invocationCallOrder[2]!,
      vi.mocked(lockSessionUser).mock.invocationCallOrder[0]!,
      vi.mocked(lockAuthSession).mock.invocationCallOrder[0]!,
      f.query.mock.invocationCallOrder[3]!,
      vi.mocked(executeLockedCoordinatedRevocation).mock
        .invocationCallOrder[0]!,
    ];

    expect(order).toEqual([...order].sort((a, b) => a - b));

    expect(f.query.mock.calls[0]?.[0].join(' ')).toContain('FOR UPDATE');
  });

  it.each([
    { ...identity, userId: 'invalid' },
    { ...identity, sessionId: 'invalid' },
  ])('rejects invalid signed identity fields', async (invalid) => {
    const f = fixture();

    await expect(
      f.service.execute(invalid, proof, authorization),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it.each([
    { ...proof, cookieSlot: 'invalid' },
    { ...proof, credential: 'invalid' },
    { ...proof, expectedRevision: -1n },
    { ...proof, expectedRevision: 9223372036854775807n },
  ])('rejects malformed context proof', async (invalid) => {
    const f = fixture();

    await expect(
      f.service.execute(identity, invalid, authorization),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.transaction).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [] },
    { rows: [context, context] },
    { rows: [{ ...context, cookieSlot: 'a'.repeat(64) }] },
    { rows: [{ ...context, credentialHash: 'a'.repeat(64) }] },
  ])('rejects unauthenticated context evidence', async ({ rows }) => {
    const f = fixture(rows);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockSessionUser).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it.each([
    { ...context, status: 'REVOKED' },
    { ...context, revision: 8n },
  ])('rejects inactive or superseded context', async (invalid) => {
    const f = fixture([invalid]);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(lockSessionUser).not.toHaveBeenCalled();
  });

  it.each([
    new Date('2026-12-18T23:59:59.999Z'),
    new Date('2026-12-19T00:00:00.000Z'),
    new Date(NaN),
  ])('rejects expired or invalid context expiry %#', async (expiresAt) => {
    const f = fixture([{ ...context, expiresAt }]);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.query).toHaveBeenCalledTimes(2);
    expect(lockSessionUser).not.toHaveBeenCalled();
    expect(lockAuthSession).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [] },
    {
      rows: [
        { now: new Date('2026-12-19T00:00:00.000Z') },
        { now: new Date('2026-12-19T00:00:00.000Z') },
      ],
    },
    { rows: [{ now: new Date(NaN) }] },
    { rows: [{ now: null }] },
    { rows: [{ now: '2026-12-19T00:00:00.000Z' }] },
  ])('rejects malformed database clock evidence %#', async ({ rows }) => {
    const f = fixture([context], [session], false, rows);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(lockSessionUser).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it.each([
    {
      rows: [{ id: '40000000-0000-4000-8000-000000000004' }],
    },
    {
      rows: [
        { id: '40000000-0000-4000-8000-000000000004' },
        { id: '50000000-0000-4000-8000-000000000005' },
      ],
    },
  ])('rejects unresolved operation evidence %#', async ({ rows }) => {
    const f = fixture(
      [context],
      [session],
      false,
      [{ now: new Date('2026-12-19T00:00:00.000Z') }],
      rows,
    );

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(f.query).toHaveBeenCalledTimes(3);
    expect(lockSessionUser).not.toHaveBeenCalled();
    expect(lockAuthSession).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it('checks every unresolved database lifecycle status', async () => {
    const f = fixture();

    await f.service.execute(identity, proof, authorization);

    const sqlParts: unknown = f.query.mock.calls[2]?.[0];

    if (
      !Array.isArray(sqlParts) ||
      !sqlParts.every((part: unknown) => typeof part === 'string')
    ) {
      throw new Error('Expected SQL template string segments.');
    }

    const sql: string = sqlParts.join(' ');

    expect(sql).toBeDefined();

    const predicate = sql?.match(/status\s+IN\s*\(([^)]+)\)/);

    expect(predicate).not.toBeNull();
    expect(predicate).toBeDefined();

    const statuses = Array.from(
      (predicate?.[1] ?? '').matchAll(/'([A-Z_]+)'/g),
      (match) => match[1],
    ).sort();

    expect(statuses).toEqual([
      'ACCOUNT_COMMITTED',
      'COMMITTED',
      'PREPARED',
      'PROCESSING',
      'RECOVERY_REQUIRED',
    ]);

    expect(sql).toContain('FOR UPDATE');
    expect(sql).toContain('"contextId"');
  });

  it('does not block terminal historical operation statuses', async () => {
    const f = fixture();

    await f.service.execute(identity, proof, authorization);

    const sqlParts: unknown = f.query.mock.calls[2]?.[0];

    if (
      !Array.isArray(sqlParts) ||
      !sqlParts.every((part: unknown) => typeof part === 'string')
    ) {
      throw new Error('Expected SQL template string segments.');
    }

    const sql: string = sqlParts.join(' ');

    for (const status of [
      'ACKNOWLEDGED',
      'FAILED',
      'CANCELLED',
      'RECOVERED',
      'HANDED_OFF',
    ]) {
      expect(sql).not.toContain("'" + status + "'");
    }
  });

  it('fails closed if the operation guard query fails', async () => {
    const f = fixture();

    f.query.mockReset();
    f.query
      .mockResolvedValueOnce([context])
      .mockResolvedValueOnce([{ now: new Date('2026-12-19T00:00:00.000Z') }])
      .mockRejectedValueOnce(new Error('Synthetic operation query failure'));

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(lockSessionUser).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it('stops if the user lock cannot be acquired', async () => {
    const f = fixture();

    vi.mocked(lockSessionUser).mockResolvedValueOnce(false);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(lockAuthSession).not.toHaveBeenCalled();
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it('stops if the session lock cannot be acquired', async () => {
    const f = fixture();

    vi.mocked(lockAuthSession).mockResolvedValueOnce(false);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(f.query).toHaveBeenCalledTimes(3);
    expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
  });

  it.each([{ rows: [] }, { rows: [session, session] }])(
    'rejects ambiguous session evidence',
    async ({ rows }) => {
      const f = fixture([context], rows);

      await expect(
        f.service.execute(identity, proof, authorization),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(executeLockedCoordinatedRevocation).not.toHaveBeenCalled();
    },
  );

  it('passes restricted authorization without changing credentials', async () => {
    const f = fixture();

    const restricted = {
      kind: 'RESTRICTED_ACCESS',
      refreshHash: 'a'.repeat(64),
      refreshCookieSlot: 'b'.repeat(64),
    } as const;

    await f.service.execute(identity, proof, restricted);

    expect(executeLockedCoordinatedRevocation).toHaveBeenCalledWith(
      f.tx,
      identity,
      context,
      session,
      7n,
      restricted,
    );
  });

  it('passes reconciliation authorization separately', async () => {
    const revoked = {
      ...session,
      revokedAt: new Date('2026-12-18T00:00:00.000Z'),
    };

    const f = fixture([context], [revoked]);

    const reconciliation = {
      kind: 'VERIFIED_RECONCILIATION',
    } as const;

    await f.service.execute(identity, proof, reconciliation);

    expect(executeLockedCoordinatedRevocation).toHaveBeenCalledWith(
      f.tx,
      identity,
      context,
      revoked,
      7n,
      reconciliation,
    );
  });

  it('preserves unauthorized failure classification', async () => {
    const f = fixture();

    vi.mocked(executeLockedCoordinatedRevocation).mockRejectedValueOnce(
      new UnauthorizedException(),
    );

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('preserves conflict failure classification', async () => {
    const f = fixture();

    vi.mocked(executeLockedCoordinatedRevocation).mockRejectedValueOnce(
      new ConflictException(),
    );

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not disclose internal database errors', async () => {
    const f = fixture();

    vi.mocked(executeLockedCoordinatedRevocation).mockRejectedValueOnce(
      new Error('Synthetic internal database detail'),
    );

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toThrow('Authentication reconciliation temporarily unavailable.');
  });

  it('never returns success after a failed commit', async () => {
    const f = fixture([context], [session], true);

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(executeLockedCoordinatedRevocation).toHaveBeenCalledTimes(1);
  });

  it('stops when transaction configuration fails', async () => {
    const f = fixture();

    vi.mocked(configureSessionTransaction).mockRejectedValueOnce(
      new Error('Configuration failed'),
    );

    await expect(
      f.service.execute(identity, proof, authorization),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(f.query).not.toHaveBeenCalled();
    expect(lockSessionUser).not.toHaveBeenCalled();
  });
});
