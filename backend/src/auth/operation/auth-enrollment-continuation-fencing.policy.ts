import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

import type {
  Prisma,
} from '../../../generated/prisma/client.js';

import {
  BrowserContextCredentialService,
} from '../browser-context/browser-context-credential.service.js';

import {
  isContextActiveWithinLifetime,
} from '../browser-context/browser-context-lifecycle.policy.js';

import type {
  BrowserContextLifecycleSnapshot,
} from '../browser-context/browser-context-lifecycle.policy.js';

import type {
  ContextProof,
} from './auth-operation-persistence.service.js';

import {
  isValidContextRevision,
  matchesContextRevision,
  isRecoveryCredentialWithinLifetime,
} from './auth-operation-lifecycle.policy.js';

import type {
  AuthOperationLifecycleKind,
  AuthOperationLifecycleStatus,
} from './auth-operation-lifecycle.policy.js';

interface OperationFenceProof {
  readonly context: ContextProof;
  readonly recoveryCookieSlot: unknown;
  readonly recoveryCredential: unknown;
  readonly expectedKind: unknown;
}

interface FenceContext
  extends BrowserContextLifecycleSnapshot {
  readonly id: string;
  readonly cookieSlot: string;
  readonly credentialHash: string;
}

interface FenceOperation {
  readonly userId: string | null;
  readonly sessionId: string | null;
  readonly accountCommittedAt: Date | null;
  readonly committedAt: Date | null;
  readonly acknowledgedAt: Date | null;
  readonly resolvedAt: Date | null;
  readonly id: string;
  readonly contextId: string;
  readonly kind: AuthOperationLifecycleKind;
  readonly status: AuthOperationLifecycleStatus;
  readonly recoveryTokenHash: string;
  readonly recoveryCookieSlot: string;
  readonly expectedContextRevision: bigint;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly credentialConfirmedAt: Date | null;
  readonly processingDeadlineAt: Date | null;
}

export interface LockedEnrollmentContinuationFence {
  readonly userId: string;
  readonly accountCommittedAt: Date;
  readonly contextId: string;
  readonly operationId: string;
  readonly kind: AuthOperationLifecycleKind;
  readonly revision: bigint;
  readonly processingDeadlineAt: Date;
}

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException(
    'Invalid authentication operation',
  );
}

function unavailable(): ConflictException {
  return new ConflictException(
    'Authentication operation unavailable',
  );
}

function validDate(value: unknown): value is Date {
  return (
    value instanceof Date &&
    Number.isFinite(value.getTime())
  );
}

function validateFenceProof(
  proof: OperationFenceProof,
  credentials: BrowserContextCredentialService,
): void {
  if (
    !proof ||
    !proof.context ||
    !credentials.isValidCookieSlot(
      proof.context.cookieSlot,
    ) ||
    !credentials.isValidCredential(
      proof.context.credential,
    ) ||
    !isValidContextRevision(
      proof.context.expectedRevision,
    ) ||
    !credentials.isValidCookieSlot(
      proof.recoveryCookieSlot,
    ) ||
    !credentials.isValidCredential(
      proof.recoveryCredential,
    ) ||
    proof.expectedKind !== 'GOOGLE_ENROLLMENT'
  ) {
    throw unauthorized();
  }
}

export function assertEnrollmentContinuationEligibility(
  context: FenceContext,
  operation: FenceOperation,
  proof: OperationFenceProof,
  credentials: BrowserContextCredentialService,
  now: Date,
): void {
  validateFenceProof(proof, credentials);

  if (
    !context ||
    !operation ||
    context.cookieSlot !== proof.context.cookieSlot ||
    !credentials.matchesCredential(
      proof.context.credential,
      context.credentialHash,
    ) ||
    operation.contextId !== context.id ||
    operation.kind !== proof.expectedKind ||
    operation.recoveryCookieSlot !==
      proof.recoveryCookieSlot ||
    !credentials.matchesCredential(
      proof.recoveryCredential,
      operation.recoveryTokenHash,
    )
  ) {
    throw unauthorized();
  }

  if (
    !validDate(now) ||
    !isContextActiveWithinLifetime(context, now) ||
    !matchesContextRevision(
      proof.context.expectedRevision,
      context.revision,
    ) ||
    !matchesContextRevision(
      operation.expectedContextRevision,
      context.revision,
    ) ||
    operation.status !== 'ACCOUNT_COMMITTED' ||
    typeof operation.userId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(operation.userId) ||
    operation.sessionId !== null ||
    operation.committedAt !== null ||
    operation.acknowledgedAt !== null ||
    operation.resolvedAt !== null ||
    !validDate(operation.accountCommittedAt) ||
    operation.accountCommittedAt < operation.createdAt ||
    operation.accountCommittedAt >= operation.expiresAt ||
    operation.accountCommittedAt > now ||
    operation.processingDeadlineAt !== null ||
    !isRecoveryCredentialWithinLifetime(
      operation.createdAt,
      operation.expiresAt,
      now,
    ) ||
    !validDate(operation.credentialConfirmedAt) ||
    operation.credentialConfirmedAt <
      operation.createdAt ||
    operation.credentialConfirmedAt >=
      operation.expiresAt ||
    operation.credentialConfirmedAt > now ||
    operation.accountCommittedAt < operation.credentialConfirmedAt
  ) {
    throw unavailable();
  }
}

/**
 * Internal transaction helper.
 *
 * The caller owns the transaction and must configure
 * its lock timeout before invoking this helper.
 *
 * Lock order: browser context -> authentication operation.
 *
 * This helper does not authenticate an account, issue
 * credentials, open a nested transaction, or establish
 * a successful mutation outcome.
 */
export async function beginLockedEnrollmentContinuation(
  tx: Prisma.TransactionClient,
  credentials: BrowserContextCredentialService,
  proof: OperationFenceProof,
  requestedDeadline: Date,
): Promise<LockedEnrollmentContinuationFence> {
  validateFenceProof(proof, credentials);

  if (!validDate(requestedDeadline)) {
    throw unavailable();
  }

  const contexts = await tx.$queryRaw<FenceContext[]>`
    SELECT
      id,
      "cookieSlot",
      "credentialHash",
      status,
      revision,
      "createdAt",
      "expiresAt"
    FROM "AuthBrowserContext"
    WHERE "cookieSlot" = ${proof.context.cookieSlot}
    FOR UPDATE
  `;

  const context = contexts[0];

  if (
    contexts.length !== 1 ||
    !context ||
    context.cookieSlot !== proof.context.cookieSlot ||
    !credentials.matchesCredential(
      proof.context.credential,
      context.credentialHash,
    )
  ) {
    throw unauthorized();
  }

  const operations = await tx.$queryRaw<FenceOperation[]>`
    SELECT
      id,
      "contextId",
      kind,
      status,
      "recoveryTokenHash",
      "recoveryCookieSlot",
      "expectedContextRevision",
      "createdAt",
      "expiresAt",
      "credentialConfirmedAt",
      "userId",
      "sessionId",
      "accountCommittedAt",
      "committedAt",
      "acknowledgedAt",
      "resolvedAt",
      "processingDeadlineAt"
    FROM "AuthOperation"
    WHERE "contextId" = ${context.id}::uuid
      AND "recoveryCookieSlot" = ${proof.recoveryCookieSlot}
    FOR UPDATE
  `;

  if (operations.length !== 1 || !operations[0]) {
    throw unauthorized();
  }

  const operation = operations[0];

  const clock = await tx.$queryRaw<Array<{ now: Date }>>`
    SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now
  `;

  if (
    clock.length !== 1 ||
    !validDate(clock[0]?.now)
  ) {
    throw new Error(
      'Authentication database clock unavailable',
    );
  }

  const now = clock[0].now;

  assertEnrollmentContinuationEligibility(
    context,
    operation,
    proof,
    credentials,
    now,
  );

  const deadline = new Date(Math.min(
    requestedDeadline.getTime(),
    context.expiresAt.getTime(),
    operation.expiresAt.getTime(),
  ));

  if (deadline <= now) {
    throw unavailable();
  }

  if (
    !operation.userId ||
    !validDate(operation.accountCommittedAt)
  ) {
    throw unavailable();
  }

  return Object.freeze({
    userId: operation.userId,
    accountCommittedAt: operation.accountCommittedAt,
    contextId: context.id,
    operationId: operation.id,
    kind: operation.kind,
    revision: context.revision,
    processingDeadlineAt: deadline,
  });
}
