import {
  beforeEach, describe, expect, it, vi,
} from 'vitest';

import type {
  Prisma, PrismaClient,
} from '../../generated/prisma/client.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  authorizeAuctionTransaction,
} from './auction-transactional-authorization.js';

import {
  lockAndValidateAuctionActor,
} from './auction-locked-session.js';

import {
  prepareFullyCustomisedRetentionDraft,
} from './fully-customised-retention-draft.js';

import {
  createAuthorizedCustomRetentionDraft,
  saveAuthorizedCustomRetentionDraft,
  loadAuthorizedCustomRetentionDraft,
  type CustomRetentionConfiguration,
} from './fully-customised-retention-persistence.js';

vi.mock('./auction-transactional-authorization.js', () => ({
  authorizeAuctionTransaction: vi.fn(),
}));

vi.mock('./auction-locked-session.js', () => ({
  lockAndValidateAuctionActor: vi.fn(),
}));

vi.mock('./fully-customised-retention-draft.js', () => ({
  prepareFullyCustomisedRetentionDraft: vi.fn(),
}));

const HOST = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const AUCTION = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';

const config = {} as CustomRetentionConfiguration;

function authentication(): AuthenticatedSession {
  return {
    identity: {
      userId: HOST,
      sessionId: SESSION,
      expiresAt: Math.floor(Date.now() / 1000) + 600,
    },
    session: {
      userId: HOST,
      sessionId: SESSION,
    },
  } as AuthenticatedSession;
}

function fixture() {
  let stored: {
    auctionId: string;
    schemaVersion: number;
    revision: number;
    payload: unknown;
    contentDigest: string;
  } | null = null;

  const actor = {
    userId: HOST,
    sessionId: SESSION,
    emailVerified: true,
    sessionExpiresAt: Date.now() + 600000,
    auctionId: AUCTION,
    permission: 'CONFIGURE' as const,
    teamId: null,
  };

  const parent = {
    id: AUCTION,
    hostUserId: HOST,
    mode: 'CUSTOM',
    format: 'CUSTOM_RETENTION',
    status: 'DRAFT',
    phase: 'IDLE',
    leagueId: null,
    season: null,
    leagueRulesId: null,
    rulebookId: null,
    datasetId: null,
    configurationLockedAt: null,
    queueFinalizedAt: null,
  };

  const count = vi.fn(async () => 0);

  const create = vi.fn(async (
    input: { data: { id: string } },
  ) => ({ id: input.data.id }));

  const findUnique = vi.fn(async () => parent);

  const query = vi.fn(async (
    parts: TemplateStringsArray,
    ...values: unknown[]
  ) => {
    const sql = parts.join('?').trim();

    if (sql.startsWith('SELECT')) {
      return stored ? [stored] : [];
    }

    if (sql.startsWith('INSERT')) {
      stored = {
        auctionId: String(values[0]),
        schemaVersion: 1,
        revision: 1,
        payload: JSON.parse(String(values[1])),
        contentDigest: String(values[2]),
      };

      return [stored];
    }

    if (sql.startsWith('UPDATE')) {
      stored = {
        auctionId: String(values[3]),
        schemaVersion: 1,
        revision: Number(values[0]),
        payload: JSON.parse(String(values[1])),
        contentDigest: String(values[2]),
      };

      return [stored];
    }

    throw new Error('Unexpected persistence SQL');
  });

  const tx = {
    $executeRaw: vi.fn(async () => 0),
    $queryRaw: query,
    auction: { create, findUnique },
    auctionTeam: { count },
    auctionPlayer: { count },
    bid: { count },
    auctionRetainedPlayer: { count },
    auctionPlayerAllocation: { count },
  } as unknown as Prisma.TransactionClient;

  const transaction = vi.fn(async (
    work: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ) => work(tx));

  const prisma = {
    $transaction: transaction,
  } as unknown as Pick<PrismaClient, '$transaction'>;

  const auth = authentication();

  vi.mocked(lockAndValidateAuctionActor)
    .mockResolvedValue(actor);

  vi.mocked(authorizeAuctionTransaction)
    .mockResolvedValue(actor);

  vi.mocked(prepareFullyCustomisedRetentionDraft)
    .mockImplementation(input => ({
      auctionId: input.auctionId,
      mode: 'CUSTOM',
      format: 'CUSTOM_RETENTION',
      currency: 'INR',
      teamPurse: '100000.00',
      teams: [],
      previousPlayers: [],
    } as unknown as ReturnType<
      typeof prepareFullyCustomisedRetentionDraft
    >));

  const save = (revision = 0) =>
    saveAuthorizedCustomRetentionDraft(
      prisma, auth, AUCTION, revision, config,
    );

  const load = () =>
    loadAuthorizedCustomRetentionDraft(
      prisma, auth, AUCTION,
    );

  const start = () =>
    createAuthorizedCustomRetentionDraft(
      prisma, auth, 'Synthetic auction', 'PRIVATE', config,
    );

  return {
    save, load, start, actor, parent,
    count, create, transaction, query,
    findUnique,
    getStored: () => stored,
  };
}

describe('Custom retention transactional persistence', () => {
  beforeEach(() => vi.resetAllMocks());

  it('creates an explicit custom retention draft', async () => {
    const f = fixture();
    const result = await f.start();

    expect(result.revision).toBe(1);

    expect(f.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          mode: 'CUSTOM',
          format: 'CUSTOM_RETENTION',
          status: 'DRAFT',
          hostUserId: HOST,
        }),
      }),
    );
  });

  it('rejects unverified accounts before creating an auction', async () => {
    const f = fixture();
    f.actor.emailVerified = false;

    await expect(f.start()).rejects.toThrow(/permission denied/);
    expect(f.create).not.toHaveBeenCalled();
  });

  it('rejects expired sessions', async () => {
    const f = fixture();
    f.actor.sessionExpiresAt = Date.now() - 1;

    await expect(f.save()).rejects.toThrow(/permission denied/);
  });

  it('saves the initial revision', async () => {
    const f = fixture();
    const result = await f.save();

    expect(result.auctionId).toBe(AUCTION);
    expect(result.revision).toBe(1);
    expect(result.contentDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('increments revision and binds the new digest', async () => {
    const f = fixture();

    const first = await f.save();
    const second = await f.save(1);

    expect(second.revision).toBe(2);
    expect(second.contentDigest).not.toBe(first.contentDigest);
  });

  it('rejects stale revisions', async () => {
    const f = fixture();
    await f.save();

    await expect(f.save(0))
      .rejects.toThrow(/inconsistent/);

    expect(f.getStored()?.revision).toBe(1);
  });

  it.each([-1, 0.5, NaN, Infinity, 2147483647])(
    'rejects invalid revision %s',
    async revision => {
      const f = fixture();
      await expect(f.save(revision)).rejects.toThrow();
      expect(f.transaction).not.toHaveBeenCalled();
    },
  );

  it('rejects corrupted stored content on read', async () => {
    const f = fixture();
    await f.save();

    f.getStored()!.contentDigest = '0'.repeat(64);

    await expect(f.load()).rejects.toThrow(/inconsistent/);
  });

  it('does not overwrite corrupted stored content', async () => {
    const f = fixture();
    await f.save();

    f.getStored()!.contentDigest = '0'.repeat(64);

    await expect(f.save(1)).rejects.toThrow(/inconsistent/);
    expect(f.getStored()?.revision).toBe(1);
  });

  it('requires the actual host', async () => {
    const f = fixture();
    f.parent.hostUserId = OTHER;

    await expect(f.save()).rejects.toThrow(/permission denied/);
  });

  it.each([
    ['format', 'FRESH_SQUAD'],
    ['mode', 'EXISTING_LEAGUE'],
    ['status', 'ACTIVE'],
    ['phase', 'LIVE'],
    ['configurationLockedAt', new Date()],
    ['queueFinalizedAt', new Date()],
  ])('rejects incompatible parent field %s', async (key, value) => {
    const f = fixture();

    Object.assign(f.parent, { [String(key)]: value });

    await expect(f.save()).rejects.toThrow(/inconsistent/);
  });

  it('rejects edits after initialized financial records exist', async () => {
    const f = fixture();
    f.count.mockResolvedValue(1);

    await expect(f.save()).rejects.toThrow(/inconsistent/);
  });

  it('returns null when a draft record is absent', async () => {
    const f = fixture();
    await expect(f.load()).resolves.toBeNull();
  });

  it('loads a verified stored draft', async () => {
    const f = fixture();

    const saved = await f.save();

    await expect(f.load()).resolves.toEqual(saved);
  });

  it('rejects denied transactional authorization', async () => {
    const f = fixture();

    vi.mocked(authorizeAuctionTransaction)
      .mockRejectedValueOnce(new Error('Authorization denied'));

    await expect(f.save()).rejects.toThrow('Authorization denied');
    expect(f.query).not.toHaveBeenCalled();
  });
});
