import type {
  PrismaService,
} from '../prisma.service.js';

import type {
  AuthenticatedSession,
} from '../auth/http/authenticated-session.service.js';

import {
  FreshSquadHostAuthority,
  type TrustedConfigurationLoader,
} from './fresh-squad-host-authority.js';

import {
  PrismaFreshSquadInitializationStore,
} from './fresh-squad-initialization-prisma.js';

import {
  initializeFreshSquadDraft,
} from './fresh-squad-initialization-transaction.js';

/**
 * Internal application entry point.
 *
 * Authentication must originate from requireActiveSession().
 * Configuration must originate from a trusted server loader.
 *
 * No client-supplied actor identity or authority implementation.
 * No public endpoint or auction activation.
 */
export async function initializeAuthorizedFreshSquadDraft(
  prisma: Pick<PrismaService, '$transaction'>,
  authenticated: AuthenticatedSession,
  auctionId: string,
  loadConfiguration: TrustedConfigurationLoader,
) {
  const authority = new FreshSquadHostAuthority(
    authenticated,
    loadConfiguration,
  );

  const store = new PrismaFreshSquadInitializationStore(
    prisma,
    authority,
  );

  return initializeFreshSquadDraft(
    store,
    auctionId,
    authenticated.identity.userId,
  );
}
