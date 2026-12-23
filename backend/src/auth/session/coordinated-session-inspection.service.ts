import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { BrowserContextCredentialService } from '../browser-context/browser-context-credential.service.js';
import { isValidUserId } from '../account/account-id.policy.js';
import {
  configureSessionTransaction,
  lockSessionUser,
  lockAuthSession,
  SESSION_TRANSACTION_OPTIONS,
} from './session-transaction.policy.js';

import { verifyLockedRevokedRefreshProof } from './coordinated-revoked-refresh-proof.policy.js';
import { isCanonicalRefreshTokenHash } from './refresh-token.policy.js';
import { isRefreshCookieSlot } from './coordinated-refresh-binding.policy.js';

interface RestrictedInspectionProof {
  readonly refreshHash: string;
  readonly refreshCookieSlot: string;
}

interface InspectionIdentity {
  readonly userId: string;
  readonly sessionId: string;
  readonly expiresAt: number;
}

interface InspectionContextProof {
  readonly cookieSlot: string;
  readonly credential: string;
  readonly expectedRevision: bigint;
}

type InspectionResult = Readonly<{
  status:
    | 'ACTIVE'
    | 'REVOKED'
    | 'REVOKED_RECONCILIATION_REQUIRED';
  userId: string;
  sessionId: string;
  contextRevision: bigint;
}>;

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException('Invalid authentication credentials.');
}

function unavailable(): ConflictException {
  return new ConflictException('Authentication inspection unavailable.');
}

function validDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

@Injectable()
export class CoordinatedSessionInspectionService {
  private readonly credentials = new BrowserContextCredentialService();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Read-only inspection of an exact signed session and context.
   * No session creation, rotation, revocation, authority transfer,
   * operation completion or record modification.
   */
  async inspect(
    identity: InspectionIdentity,
    proof: InspectionContextProof,
  ): Promise<InspectionResult> {
    return this.inspectInternal(identity, proof);
  }

  /**
   * Expired signed evidence may inspect only the exact
   * already-revoked authoritative session with its
   * retained current refresh credential.
   */
  async inspectExpired(
    identity: InspectionIdentity,
    proof: InspectionContextProof,
    restricted: RestrictedInspectionProof,
  ): Promise<InspectionResult> {
    if (
      !restricted ||
      !isCanonicalRefreshTokenHash(restricted.refreshHash) ||
      !isRefreshCookieSlot(restricted.refreshCookieSlot)
    ) {
      throw unauthorized();
    }

    return this.inspectInternal(
      identity,
      proof,
      Object.freeze({ ...restricted }),
    );
  }

  private async inspectInternal(
    identity: InspectionIdentity,
    proof: InspectionContextProof,
    restricted?: RestrictedInspectionProof,
  ): Promise<InspectionResult> {
    if (
      !identity ||
      !isValidUserId(identity.userId) ||
      !isValidUserId(identity.sessionId) ||
      !Number.isSafeInteger(identity.expiresAt) ||
      identity.expiresAt <= 0 ||
      !proof ||
      !this.credentials.isValidCookieSlot(proof.cookieSlot) ||
      !this.credentials.isValidCredential(proof.credential) ||
      typeof proof.expectedRevision !== 'bigint' ||
      proof.expectedRevision < 1n ||
      proof.expectedRevision > 9223372036854775807n
    ) {
      throw unauthorized();
    }

    const userId = identity.userId.toLowerCase();
    const sessionId = identity.sessionId.toLowerCase();
    const tokenExpiry = identity.expiresAt;
    const expected = Object.freeze({ ...proof });

    try {
      return await this.prisma.$transaction(async (tx) => {
        await configureSessionTransaction(tx);

        const contexts = await tx.$queryRaw<
          Array<{
            id: string;
            cookieSlot: string;
            credentialHash: string;
            status: string;
            revision: bigint;
            expiresAt: Date;
          }>
        >`
          SELECT id, "cookieSlot", "credentialHash",
                 status, revision, "expiresAt"
          FROM "AuthBrowserContext"
          WHERE "cookieSlot" = ${expected.cookieSlot}
          FOR UPDATE
        `;

        const context = contexts[0];

        if (
          contexts.length !== 1 ||
          !context ||
          context.cookieSlot !== expected.cookieSlot ||
          !this.credentials.matchesCredential(
            expected.credential,
            context.credentialHash,
          )
        ) {
          throw unauthorized();
        }

        if (
          context.status !== 'ACTIVE' ||
          context.revision !== expected.expectedRevision
        ) {
          throw unavailable();
        }

        const unresolved = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id
          FROM "AuthOperation"
          WHERE "contextId" = ${context.id}::uuid
            AND status IN (
              'PREPARED',
              'PROCESSING',
              'ACCOUNT_COMMITTED',
              'COMMITTED',
              'RECOVERY_REQUIRED'
            )
          ORDER BY id
          FOR UPDATE
        `;

        if (unresolved.length !== 0) {
          throw unavailable();
        }

        const preparations = await tx.$queryRaw<Array<{ requestId: string }>>`
          SELECT p."requestId"
          FROM "AuthPreparationRequest" p
          LEFT JOIN "AuthOperation" o
            ON o.id = p."operationId"
          WHERE p."contextId" = ${context.id}::uuid
            AND p.status = 'PREPARED'
            AND (
              o.id IS NULL
              OR o."contextId" IS DISTINCT FROM p."contextId"
              OR o.status NOT IN (
                'ACKNOWLEDGED',
                'FAILED',
                'CANCELLED',
                'RECOVERED',
                'HANDED_OFF'
              )
            )
        `;

        if (preparations.length !== 0) {
          throw unavailable();
        }

        if (
          !(await lockSessionUser(tx, userId)) ||
          !(await lockAuthSession(tx, userId, sessionId))
        ) {
          throw unauthorized();
        }

        const clocks = await tx.$queryRaw<Array<{ now: Date }>>`
          SELECT date_trunc(
            'milliseconds',
            clock_timestamp() AT TIME ZONE 'UTC'
          ) AS now
        `;

        const now = clocks[0]?.now;

        if (
          clocks.length !== 1 ||
          !validDate(now) ||
          !validDate(context.expiresAt) ||
          context.expiresAt <= now ||
          (
            restricted
              ? tokenExpiry > Math.floor(now.getTime() / 1000)
              : tokenExpiry <= Math.floor(now.getTime() / 1000)
          )
        ) {
          throw unavailable();
        }

        const sessions = await tx.$queryRaw<
          Array<{
            id: string;
            userId: string;
            browserContextId: string | null;
            isContextAuthoritative: boolean;
            authorityReleasedAtRevision: bigint | null;
            revokedAt: Date | null;
            expiresAt: Date;
          }>
        >`
          SELECT id, "userId", "browserContextId",
                 "isContextAuthoritative",
                 "authorityReleasedAtRevision",
                 "revokedAt", "expiresAt"
          FROM "AuthSession"
          WHERE id = ${sessionId}::uuid
            AND "userId" = ${userId}::uuid
        `;

        const session = sessions[0];

        if (
          sessions.length !== 1 ||
          !session ||
          session.id !== sessionId ||
          session.userId !== userId ||
          session.browserContextId !== context.id
        ) {
          throw unauthorized();
        }

        const evidence = {
          userId,
          sessionId,
          contextRevision: context.revision,
        };

        if (restricted) {
          if (
            !validDate(session.revokedAt) ||
            session.revokedAt > now ||
            session.isContextAuthoritative !== true ||
            session.authorityReleasedAtRevision !== null ||
            !validDate(session.expiresAt) ||
            session.expiresAt <= now
          ) {
            throw unauthorized();
          }

          await verifyLockedRevokedRefreshProof(
            tx,
            { userId, sessionId },
            context,
            session,
            expected.expectedRevision,
            restricted.refreshHash,
            restricted.refreshCookieSlot,
          );

          return Object.freeze({
            status: 'REVOKED_RECONCILIATION_REQUIRED' as const,
            ...evidence,
          });
        }

        if (
          session.revokedAt === null &&
          session.isContextAuthoritative === true &&
          session.authorityReleasedAtRevision === null &&
          validDate(session.expiresAt) &&
          session.expiresAt > now
        ) {
          return Object.freeze({
            status: 'ACTIVE' as const,
            ...evidence,
          });
        }

        // A revoked session may retain context authority
        // after account-wide password-reset revocation.
        // Inspection reports this condition without
        // releasing authority or modifying any record.
        if (
          validDate(session.revokedAt) &&
          session.revokedAt <= now &&
          session.isContextAuthoritative === true &&
          session.authorityReleasedAtRevision === null
        ) {
          return Object.freeze({
            status: 'REVOKED_RECONCILIATION_REQUIRED' as const,
            ...evidence,
          });
        }

        if (
          validDate(session.revokedAt) &&
          session.revokedAt <= now &&
          session.isContextAuthoritative === false &&
          typeof session.authorityReleasedAtRevision === 'bigint' &&
          session.authorityReleasedAtRevision >= 1n &&
          session.authorityReleasedAtRevision <= context.revision
        ) {
          return Object.freeze({
            status: 'REVOKED' as const,
            ...evidence,
          });
        }

        throw unavailable();
      }, SESSION_TRANSACTION_OPTIONS);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw unauthorized();
      }

      if (error instanceof ConflictException) {
        throw unavailable();
      }

      throw new ServiceUnavailableException(
        'Authentication inspection temporarily unavailable.',
      );
    }
  }
}
