import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  isValidUserId,
} from '../account/account-id.policy.js';

/**
 * Caller must hold User and AuthSession row locks.
 * Only completely uncoordinated sessions may enter
 * legacy refresh or legacy replay revocation.
 */
export async function isLockedLegacyRefreshSession(
  tx: Prisma.TransactionClient,
  userId: unknown,
  sessionId: unknown,
): Promise<boolean> {
  if (
    !isValidUserId(userId) ||
    !isValidUserId(sessionId)
  ) {
    return false;
  }

  const row = await tx.authSession.findUnique({
    where: {
      id: sessionId.toLowerCase(),
    },
    select: {
      id: true,
      userId: true,
      browserContextId: true,
      refreshCookieSlot: true,
      refreshGeneration: true,
      isContextAuthoritative: true,
      creationOperationId: true,
    },
  });

  return (
    !!row &&
    row.id === sessionId.toLowerCase() &&
    row.userId === userId.toLowerCase() &&
    row.browserContextId === null &&
    row.refreshCookieSlot === null &&
    row.refreshGeneration === null &&
    row.isContextAuthoritative === false &&
    row.creationOperationId === null
  );
}
