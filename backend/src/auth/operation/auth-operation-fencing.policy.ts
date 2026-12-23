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
  isOperationKind,
  isValidContextRevision,
  matchesContextRevision,
  isRecoveryCredentialWithinLifetime,
} from './auth-operation-lifecycle.policy.js';

import type {
  AuthOperationLifecycleKind,
  AuthOperationLifecycleStatus,
} from './auth-operation-lifecycle.policy.js';

export interface OperationFenceProof {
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

export interface LockedOperationFence {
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

export function validateFenceProof(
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
    !isOperationKind(proof.expectedKind) ||
    proof.expectedKind === 'PASSWORD_RESET' ||
    proof.expectedKind === 'SESSION_RECOVERY'
  ) {
    throw unauthorized();
  }
}

export function assertFenceEligibility(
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
    operation.status !== 'PREPARED' ||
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
    operation.credentialConfirmedAt > now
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
export async function beginLockedOperation(
  tx: Prisma.TransactionClient,
  credentials: BrowserContextCredentialService,
  proof: OperationFenceProof,
  requestedDeadline: Date,
): Promise<LockedOperationFence> {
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

  assertFenceEligibility(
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

  const updated = await tx.authOperation.updateMany({
    where: {
      id: operation.id,
      contextId: context.id,
      kind: operation.kind,
      status: 'PREPARED',
      expectedContextRevision: context.revision,
      credentialConfirmedAt:
        operation.credentialConfirmedAt,
      processingDeadlineAt: null,
      expiresAt: { gt: now },
    },
    data: {
      status: 'PROCESSING',
      processingDeadlineAt: deadline,
    },
  });

  if (updated.count !== 1) {
    throw unavailable();
  }

  return Object.freeze({
    contextId: context.id,
    operationId: operation.id,
    kind: operation.kind,
    revision: context.revision,
    processingDeadlineAt: deadline,
  });
}
