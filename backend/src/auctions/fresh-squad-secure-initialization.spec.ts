import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  FreshSquadHostAuthority,
} from './fresh-squad-host-authority.js';

import {
  PrismaFreshSquadInitializationStore,
} from './fresh-squad-initialization-prisma.js';

import {
  initializeFreshSquadDraft,
} from './fresh-squad-initialization-transaction.js';

import {
  initializeAuthorizedFreshSquadDraft,
} from './fresh-squad-secure-initialization.js';

vi.mock('./fresh-squad-initialization-transaction.js', () => ({
  initializeFreshSquadDraft: vi.fn(),
}));

const HOST = '00000000-0000-4000-8000-000000000001';
const AUCTION = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-000000000003';

const prisma = {
  $transaction: vi.fn(),
} as unknown as Pick<PrismaService, '$transaction'>;

const authenticated = {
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

const loader = vi.fn();

describe('Secure Fresh Squad initialization', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('derives actor identity from authentication', async () => {
    await initializeAuthorizedFreshSquadDraft(
      prisma, authenticated, AUCTION, loader,
    );

    expect(initializeFreshSquadDraft)
      .toHaveBeenCalledExactlyOnceWith(
        expect.any(PrismaFreshSquadInitializationStore),
        AUCTION,
        HOST,
      );
  });

  it('creates a separate store for each invocation', async () => {
    await initializeAuthorizedFreshSquadDraft(
      prisma, authenticated, AUCTION, loader,
    );

    await initializeAuthorizedFreshSquadDraft(
      prisma, authenticated, AUCTION, loader,
    );

    const calls = vi.mocked(
      initializeFreshSquadDraft,
    ).mock.calls;

    expect(calls[0]?.[0]).not.toBe(calls[1]?.[0]);
  });

  it('propagates initialization failures', async () => {
    vi.mocked(initializeFreshSquadDraft)
      .mockRejectedValueOnce(
        new Error('Initialization denied'),
      );

    await expect(
      initializeAuthorizedFreshSquadDraft(
        prisma, authenticated, AUCTION, loader,
      ),
    ).rejects.toThrow('Initialization denied');
  });

  it('constructs the real host authority', async () => {
    await initializeAuthorizedFreshSquadDraft(
      prisma, authenticated, AUCTION, loader,
    );

    const store = vi.mocked(
      initializeFreshSquadDraft,
    ).mock.calls[0]?.[0];

    expect(store).toMatchObject({
      authority: expect.any(FreshSquadHostAuthority),
    });
  });
});
