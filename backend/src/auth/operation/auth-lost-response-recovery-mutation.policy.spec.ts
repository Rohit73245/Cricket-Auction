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
  recoverLockedSessionOutcome,
  type LockedLostResponseRecoveryEvidence,
} from './auth-lost-response-recovery-mutation.policy.js';

const operationId =
  '10000000-0000-4000-8000-000000000001';

const contextId =
  '10000000-0000-4000-8000-000000000002';

const userId =
  '10000000-0000-4000-8000-000000000003';

const sessionId =
  '10000000-0000-4000-8000-000000000004';

const createdAt =
  new Date('2026-12-14T00:00:00.000Z');

const at = (offset: number) =>
  new Date(createdAt.getTime() + offset);

function fixture(
  overrides:
    Partial<LockedLostResponseRecoveryEvidence> = {},
): LockedLostResponseRecoveryEvidence {
  return {
    operationId,
    contextId,
    userId,
    sessionId,
    kind: 'EMAIL_LOGIN',
    status: 'COMMITTED',
    refreshOutcome: null,
    expectedContextRevision: 1n,
    currentContextRevision: 2n,
    createdAt,
    expiresAt: at(86400000),
    credentialConfirmedAt: at(1000),
    accountCommittedAt: null,
    committedAt: at(2000),
    acknowledgedAt: null,
    resolvedAt: null,
    successorOperationId: null,
    now: at(5000),
    ...overrides,
  };
}

function database() {
  const query = vi.fn();

  const tx = {
    $queryRaw: query,
  } as unknown as Prisma.TransactionClient;

  return { tx, query };
}

function successfulRevocation() {
  const db = database();

  db.query
    .mockResolvedValueOnce([{ id: operationId }])
    .mockResolvedValueOnce([{ id: sessionId }])
    .mockResolvedValueOnce([{ revision: 3n }])
    .mockResolvedValueOnce([{ id: operationId }]);

  return db;
}

function successfulConfirmation() {
  const db = database();

  db.query
    .mockResolvedValueOnce([{ id: operationId }])
    .mockResolvedValueOnce([{ id: operationId }]);

  return db;
}

describe('lost-response recovery mutation', () => {
  it.each([
    'EMAIL_LOGIN',
    'GOOGLE_LOGIN',
    'GOOGLE_ENROLLMENT',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('recovers a committed %s session', async kind => {
    const { tx, query } = successfulRevocation();

    const evidence = fixture({
      kind,
      accountCommittedAt:
        kind === 'GOOGLE_ENROLLMENT'
          ? at(1500)
          : null,
      refreshOutcome:
        kind === 'SESSION_REFRESH' ||
        kind === 'SESSION_RESTORE'
          ? 'REFRESH_ROTATED'
          : null,
    });

    await expect(
      recoverLockedSessionOutcome(tx, evidence),
    ).resolves.toBe(3n);

    expect(query).toHaveBeenCalledTimes(4);
  });

  it.each([
    'SESSION_REFRESH',
    'SESSION_RESTORE',
  ])('confirms existing replay revocation for %s',
    async kind => {
      const { tx, query } =
        successfulConfirmation();

      await expect(
        recoverLockedSessionOutcome(
          tx,
          fixture({
            kind,
            refreshOutcome:
              'REFRESH_REPLAY_REVOKED',
          }),
        ),
      ).resolves.toBe(2n);

      expect(query).toHaveBeenCalledTimes(2);

      for (const call of query.mock.calls) {
        const sql = call[0].join('?');

        expect(sql).not.toContain(
          'UPDATE "AuthSession"',
        );

        expect(sql).not.toContain(
          'UPDATE "AuthBrowserContext"',
        );
      }
    },
  );

  it('executes mutations in the required order',
    async () => {
      const { tx, query } =
        successfulRevocation();

      await recoverLockedSessionOutcome(
        tx,
        fixture(),
      );

      const sql = query.mock.calls.map(
        call => call[0].join('?'),
      );

      expect(sql[0]).toContain(
        "status = 'RECOVERY_REQUIRED'",
      );

      expect(sql[1]).toContain(
        'UPDATE "AuthSession"',
      );

      expect(sql[1]).toContain(
        '"isContextAuthoritative" = FALSE',
      );

      expect(sql[2]).toContain(
        'UPDATE "AuthBrowserContext"',
      );

      expect(sql[2]).toContain(
        'revision = c.revision + 1',
      );

      expect(sql[3]).toContain(
        "status = 'RECOVERED'",
      );

      expect(sql[3]).toContain(
        '"processingDeadlineAt" = NULL',
      );
    },
  );

  it('binds recovery to the exact persisted identities',
    async () => {
      const { tx, query } =
        successfulRevocation();

      await recoverLockedSessionOutcome(
        tx,
        fixture(),
      );

      const first = query.mock.calls[0];

      expect(first.slice(1)).toEqual(
        expect.arrayContaining([
          operationId,
          contextId,
          userId,
          sessionId,
          1n,
          2n,
        ]),
      );

      const sql = first[0].join('?');

      expect(sql).toContain(
        'other.id <> s.id',
      );

      expect(sql).toContain(
        's."creationOperationId" = o.id',
      );

      expect(sql).toContain(
        'h."rotationOperationId" = o.id',
      );

      expect(sql).toContain(
        'h."sessionId" = s.id',
      );
    },
  );

  it('uses fresh UTC database time for every mutation',
    async () => {
      const { tx, query } =
        successfulRevocation();

      await recoverLockedSessionOutcome(
        tx,
        fixture(),
      );

      for (const call of query.mock.calls) {
        const sql = call[0].join('?');

        expect(sql).toContain(
          "clock_timestamp() AT TIME ZONE 'UTC'",
        );

        expect(sql).toContain(
          'o."expiresAt" > timing.now',
        );

        expect(sql).toContain(
          'c."expiresAt" > timing.now',
        );
      }
    },
  );

  it('does not mutate the supplied evidence',
    async () => {
      const { tx } = successfulRevocation();

      const evidence = Object.freeze(fixture());

      const before = structuredClone(evidence);

      await recoverLockedSessionOutcome(
        tx,
        evidence,
      );

      expect(evidence).toEqual(before);
    },
  );

  const invalidCases: Array<
    [
      string,
      Partial<LockedLostResponseRecoveryEvidence>,
    ]
  > = [
    ['invalid operation ID', {
      operationId: 'invalid',
    }],
    ['invalid context ID', {
      contextId: 'invalid',
    }],
    ['invalid user ID', {
      userId: 'invalid',
    }],
    ['invalid session ID', {
      sessionId: 'invalid',
    }],
    ['stale context revision', {
      currentContextRevision: 1n,
    }],
    ['newer context revision', {
      currentContextRevision: 3n,
    }],
    ['expired operation', {
      now: at(86400000),
    }],
    ['acknowledged operation', {
      status: 'ACKNOWLEDGED',
      acknowledgedAt: at(3000),
    }],
    ['acknowledged timestamp', {
      acknowledgedAt: at(3000),
    }],
    ['already recovered operation', {
      status: 'RECOVERED',
      resolvedAt: at(3000),
      currentContextRevision: 3n,
    }],
    ['prepared operation', {
      status: 'PREPARED',
    }],
    ['processing operation', {
      status: 'PROCESSING',
    }],
    ['recovery-required operation', {
      status: 'RECOVERY_REQUIRED',
    }],
    ['unsupported operation kind', {
      kind: 'SESSION_LOGOUT',
    }],
    ['invalid refresh outcome', {
      kind: 'SESSION_REFRESH',
      refreshOutcome: null,
    }],
    ['unexpected refresh outcome', {
      refreshOutcome: 'REFRESH_ROTATED',
    }],
    ['successor operation', {
      successorOperationId: operationId,
    }],
    ['unexpected resolution', {
      resolvedAt: at(3000),
    }],
    ['missing committed timestamp', {
      committedAt: null,
    }],
    ['future committed timestamp', {
      committedAt: at(6000),
    }],
  ];

  it.each(invalidCases)(
    'rejects %s before database mutation',
    async (_name, overrides) => {
      const { tx, query } = database();

      await expect(
        recoverLockedSessionOutcome(
          tx,
          fixture(overrides),
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(query).not.toHaveBeenCalled();
    },
  );

  const expectedRows = [
    [{ id: operationId }],
    [{ id: sessionId }],
    [{ revision: 3n }],
    [{ id: operationId }],
  ];

  it.each([0, 1, 2, 3])(
    'rejects missing rows at mutation stage %i',
    async stage => {
      const { tx, query } = database();

      for (let i = 0; i < stage; i++) {
        query.mockResolvedValueOnce(
          expectedRows[i],
        );
      }

      query.mockResolvedValueOnce([]);

      await expect(
        recoverLockedSessionOutcome(
          tx,
          fixture(),
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(query).toHaveBeenCalledTimes(
        stage + 1,
      );
    },
  );

  it.each([0, 1, 2, 3])(
    'rejects unexpected rows at mutation stage %i',
    async stage => {
      const { tx, query } = database();

      for (let i = 0; i < stage; i++) {
        query.mockResolvedValueOnce(
          expectedRows[i],
        );
      }

      query.mockResolvedValueOnce(
        stage === 2
          ? [{ revision: 4n }]
          : [{ id: 'unexpected' }],
      );

      await expect(
        recoverLockedSessionOutcome(
          tx,
          fixture(),
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(query).toHaveBeenCalledTimes(
        stage + 1,
      );
    },
  );

  it.each([0, 1, 2, 3])(
    'propagates database failure at stage %i',
    async stage => {
      const { tx, query } = database();

      const failure =
        new Error('Injected database failure');

      for (let i = 0; i < stage; i++) {
        query.mockResolvedValueOnce(
          expectedRows[i],
        );
      }

      query.mockRejectedValueOnce(failure);

      await expect(
        recoverLockedSessionOutcome(
          tx,
          fixture(),
        ),
      ).rejects.toBe(failure);

      expect(query).toHaveBeenCalledTimes(
        stage + 1,
      );
    },
  );

  it('rejects multiple affected operation rows',
    async () => {
      const { tx, query } = database();

      query.mockResolvedValueOnce([
        { id: operationId },
        { id: operationId },
      ]);

      await expect(
        recoverLockedSessionOutcome(
          tx,
          fixture(),
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(query).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects failed replay resolution',
    async () => {
      const { tx, query } = database();

      query
        .mockResolvedValueOnce([
          { id: operationId },
        ])
        .mockResolvedValueOnce([]);

      await expect(
        recoverLockedSessionOutcome(
          tx,
          fixture({
            kind: 'SESSION_REFRESH',
            refreshOutcome:
              'REFRESH_REPLAY_REVOKED',
          }),
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(query).toHaveBeenCalledTimes(2);
    },
  );
});
