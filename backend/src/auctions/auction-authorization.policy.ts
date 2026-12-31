export type AuctionPermission =
  | 'WATCH'
  | 'CONFIGURE'
  | 'INITIALIZE'
  | 'START'
  | 'CONTROL'
  | 'BID';

export interface AuctionAuthorizationContext {
  readonly actorId: string | null;
  readonly sessionActive: boolean;
  readonly emailVerified: boolean;
  readonly auctionId: string;
  readonly hostUserId: string | null;
  readonly visibility: 'PUBLIC' | 'PRIVATE';
  readonly membershipRole: 'CO_HOST' | 'SPECTATOR' | null;
  readonly teamOwnerUserId: string | null;
  readonly teamAuctionId: string | null;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/**
 * Internal policy only.
 * All identity, membership and ownership evidence must
 * originate from trusted server-side database reads.
 * Never construct this context from a request body.
 */
export function allowsAuctionPermission(
  context: AuctionAuthorizationContext,
  permission: AuctionPermission,
): boolean {
  if (!context || !validId(context.auctionId)) {
    return false;
  }

  if (
    context.visibility !== 'PUBLIC' &&
    context.visibility !== 'PRIVATE'
  ) {
    return false;
  }

  if (
    context.membershipRole !== null &&
    context.membershipRole !== 'CO_HOST' &&
    context.membershipRole !== 'SPECTATOR'
  ) {
    return false;
  }

  if (
    context.hostUserId !== null &&
    !validId(context.hostUserId)
  ) {
    return false;
  }

  if (
    context.teamOwnerUserId !== null &&
    !validId(context.teamOwnerUserId)
  ) {
    return false;
  }

  if (
    context.teamAuctionId !== null &&
    !validId(context.teamAuctionId)
  ) {
    return false;
  }

  if (context.actorId === null) {
    return (
      permission === 'WATCH' &&
      context.visibility === 'PUBLIC'
    );
  }

  if (
    !validId(context.actorId) ||
    context.sessionActive !== true
  ) {
    return false;
  }

  const isHost =
    context.hostUserId === context.actorId;

  const ownsTeam =
    context.teamOwnerUserId === context.actorId &&
    context.teamAuctionId === context.auctionId;

  if (permission === 'WATCH') {
    return (
      context.visibility === 'PUBLIC' ||
      isHost ||
      ownsTeam ||
      context.membershipRole !== null
    );
  }

  if (
    context.emailVerified !== true ||
    context.hostUserId === null
  ) {
    return false;
  }

  switch (permission) {
    case 'CONFIGURE':
    case 'INITIALIZE':
    case 'START':
    case 'CONTROL':
      return isHost;

    case 'BID':
      return ownsTeam;

    default:
      return false;
  }
}
