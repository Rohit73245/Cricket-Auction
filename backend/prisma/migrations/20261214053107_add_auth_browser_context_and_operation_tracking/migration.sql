BEGIN;

SET LOCAL lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "AuthBrowserContextStatus" AS ENUM ('PREPARED', 'ACTIVE', 'SUPERSEDED', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "AuthOperationKind" AS ENUM ('EMAIL_LOGIN', 'GOOGLE_CHALLENGE', 'GOOGLE_LOGIN', 'GOOGLE_ENROLLMENT', 'SESSION_RESTORE', 'SESSION_REFRESH', 'SESSION_LOGOUT', 'PASSWORD_RESET', 'SESSION_RECOVERY');

-- CreateEnum
CREATE TYPE "AuthOperationStatus" AS ENUM ('PREPARED', 'PROCESSING', 'ACCOUNT_COMMITTED', 'COMMITTED', 'ACKNOWLEDGED', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED', 'RECOVERED');

-- AlterTable
ALTER TABLE "AuthSession" ADD COLUMN     "browserContextId" UUID,
ADD COLUMN     "creationOperationId" UUID,
ADD COLUMN     "isContextAuthoritative" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "refreshCookieSlot" VARCHAR(64),
ADD COLUMN     "refreshGeneration" BIGINT;

-- AlterTable
ALTER TABLE "AuthRefreshTokenHistory" ADD COLUMN     "refreshCookieSlot" VARCHAR(64),
ADD COLUMN     "refreshGeneration" BIGINT,
ADD COLUMN     "rotationOperationId" UUID;

-- AlterTable
ALTER TABLE "AuthGoogleChallenge" ADD COLUMN     "cookieSlot" VARCHAR(64),
ADD COLUMN     "operationId" UUID;

-- AlterTable
ALTER TABLE "AuthGoogleEnrollment" ADD COLUMN     "cookieSlot" VARCHAR(64),
ADD COLUMN     "operationId" UUID;

-- CreateTable
CREATE TABLE "AuthBrowserContext" (
    "id" UUID NOT NULL,
    "credentialHash" VARCHAR(64) NOT NULL,
    "cookieSlot" VARCHAR(64) NOT NULL,
    "status" "AuthBrowserContextStatus" NOT NULL DEFAULT 'PREPARED',
    "revision" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "supersededAt" TIMESTAMP(3),

    CONSTRAINT "AuthBrowserContext_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthOperation" (
    "id" UUID NOT NULL,
    "contextId" UUID,
    "kind" "AuthOperationKind" NOT NULL,
    "status" "AuthOperationStatus" NOT NULL DEFAULT 'PREPARED',
    "recoveryTokenHash" VARCHAR(64) NOT NULL,
    "recoveryCookieSlot" VARCHAR(64) NOT NULL,
    "expectedContextRevision" BIGINT,
    "userId" UUID,
    "sessionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "processingDeadlineAt" TIMESTAMP(3),
    "credentialConfirmedAt" TIMESTAMP(3),
    "accountCommittedAt" TIMESTAMP(3),
    "committedAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "AuthOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AuthBrowserContext_credentialHash_key" ON "AuthBrowserContext"("credentialHash");

-- CreateIndex
CREATE UNIQUE INDEX "AuthBrowserContext_cookieSlot_key" ON "AuthBrowserContext"("cookieSlot");

-- CreateIndex
CREATE INDEX "AuthBrowserContext_status_expiresAt_idx" ON "AuthBrowserContext"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuthOperation_recoveryTokenHash_key" ON "AuthOperation"("recoveryTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "AuthOperation_recoveryCookieSlot_key" ON "AuthOperation"("recoveryCookieSlot");

-- CreateIndex
CREATE INDEX "AuthOperation_contextId_status_idx" ON "AuthOperation"("contextId", "status");

-- CreateIndex
CREATE INDEX "AuthOperation_status_expiresAt_idx" ON "AuthOperation"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "AuthOperation_userId_createdAt_idx" ON "AuthOperation"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuthOperation_sessionId_createdAt_idx" ON "AuthOperation"("sessionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuthSession_refreshCookieSlot_key" ON "AuthSession"("refreshCookieSlot");

-- CreateIndex
CREATE UNIQUE INDEX "AuthSession_creationOperationId_key" ON "AuthSession"("creationOperationId");

-- CreateIndex
CREATE INDEX "AuthSession_browserContextId_idx" ON "AuthSession"("browserContextId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthRefreshTokenHistory_refreshCookieSlot_key" ON "AuthRefreshTokenHistory"("refreshCookieSlot");

-- CreateIndex
CREATE UNIQUE INDEX "AuthRefreshTokenHistory_rotationOperationId_key" ON "AuthRefreshTokenHistory"("rotationOperationId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthRefreshTokenHistory_sessionId_refreshGeneration_key" ON "AuthRefreshTokenHistory"("sessionId", "refreshGeneration");

-- CreateIndex
CREATE UNIQUE INDEX "AuthGoogleChallenge_operationId_key" ON "AuthGoogleChallenge"("operationId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthGoogleChallenge_cookieSlot_key" ON "AuthGoogleChallenge"("cookieSlot");

-- CreateIndex
CREATE UNIQUE INDEX "AuthGoogleEnrollment_operationId_key" ON "AuthGoogleEnrollment"("operationId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthGoogleEnrollment_cookieSlot_key" ON "AuthGoogleEnrollment"("cookieSlot");

-- AddForeignKey
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_browserContextId_fkey" FOREIGN KEY ("browserContextId") REFERENCES "AuthBrowserContext"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_creationOperationId_fkey" FOREIGN KEY ("creationOperationId") REFERENCES "AuthOperation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthRefreshTokenHistory" ADD CONSTRAINT "AuthRefreshTokenHistory_rotationOperationId_fkey" FOREIGN KEY ("rotationOperationId") REFERENCES "AuthOperation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthGoogleChallenge" ADD CONSTRAINT "AuthGoogleChallenge_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "AuthOperation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthGoogleEnrollment" ADD CONSTRAINT "AuthGoogleEnrollment_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "AuthOperation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthOperation" ADD CONSTRAINT "AuthOperation_contextId_fkey" FOREIGN KEY ("contextId") REFERENCES "AuthBrowserContext"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthOperation" ADD CONSTRAINT "AuthOperation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuthOperation" ADD CONSTRAINT "AuthOperation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AuthSession"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;



-- Browser-context invariants.

ALTER TABLE "AuthBrowserContext"
ADD CONSTRAINT "AuthBrowserContext_revision_nonnegative"
CHECK ("revision" >= 0);

ALTER TABLE "AuthBrowserContext"
ADD CONSTRAINT "AuthBrowserContext_expiry_valid"
CHECK ("expiresAt" > "createdAt");

ALTER TABLE "AuthBrowserContext"
ADD CONSTRAINT "AuthBrowserContext_supersession_valid"
CHECK (
  ("status" <> 'SUPERSEDED' OR "supersededAt" IS NOT NULL)
  AND
  ("supersededAt" IS NULL OR "supersededAt" >= "createdAt")
);

ALTER TABLE "AuthBrowserContext"
ADD CONSTRAINT "AuthBrowserContext_hash_valid"
CHECK ("credentialHash" ~ '^[0-9a-f]{64}$');


-- Authentication-operation invariants.

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_recovery_hash_valid"
CHECK ("recoveryTokenHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_recovery_expiry_valid"
CHECK (
  "expiresAt" > "createdAt"
  AND
  "expiresAt" <= "createdAt" + INTERVAL '24 hours'
);

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_context_revision_valid"
CHECK (
  (
    "contextId" IS NULL
    AND "expectedContextRevision" IS NULL
    AND "kind" = 'PASSWORD_RESET'
  )
  OR
  (
    "contextId" IS NOT NULL
    AND "expectedContextRevision" IS NOT NULL
    AND "expectedContextRevision" >= 0
  )
);

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_confirmation_timestamp_valid"
CHECK (
  "credentialConfirmedAt" IS NULL
  OR
  (
    "credentialConfirmedAt" >= "createdAt"
    AND "credentialConfirmedAt" < "expiresAt"
  )
);

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_processing_confirmation_required"
CHECK (
  "status" NOT IN (
    'PROCESSING',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'ACKNOWLEDGED'
  )
  OR "credentialConfirmedAt" IS NOT NULL
);

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_commit_timestamp_valid"
CHECK (
  (
    "committedAt" IS NULL
    OR "committedAt" >= "createdAt"
  )
  AND
  (
    "status" NOT IN ('COMMITTED', 'ACKNOWLEDGED')
    OR "committedAt" IS NOT NULL
  )
);

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_account_commit_valid"
CHECK (
  (
    "accountCommittedAt" IS NULL
    OR
    (
      "kind" = 'GOOGLE_ENROLLMENT'
      AND "accountCommittedAt" >= "createdAt"
      AND "userId" IS NOT NULL
    )
  )
  AND
  (
    "status" <> 'ACCOUNT_COMMITTED'
    OR "accountCommittedAt" IS NOT NULL
  )
);

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_acknowledgement_valid"
CHECK (
  (
    "acknowledgedAt" IS NULL
    OR
    (
      "committedAt" IS NOT NULL
      AND "acknowledgedAt" >= "committedAt"
    )
  )
  AND
  (
    "status" <> 'ACKNOWLEDGED'
    OR "acknowledgedAt" IS NOT NULL
  )
);

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_resolution_valid"
CHECK (
  (
    "resolvedAt" IS NULL
    OR "resolvedAt" >= "createdAt"
  )
  AND
  (
    "status" NOT IN ('FAILED', 'CANCELLED', 'RECOVERED')
    OR "resolvedAt" IS NOT NULL
  )
);

CREATE UNIQUE INDEX "AuthOperation_one_unresolved_per_context"
ON "AuthOperation" ("contextId")
WHERE
  "contextId" IS NOT NULL
  AND "status" IN (
    'PREPARED',
    'PROCESSING',
    'ACCOUNT_COMMITTED',
    'COMMITTED',
    'RECOVERY_REQUIRED'
  );


-- Session metadata invariants.
-- Legacy records retain null metadata and a false authority flag.

ALTER TABLE "AuthSession"
ADD CONSTRAINT "AuthSession_refresh_metadata_valid"
CHECK (
  (
    "refreshCookieSlot" IS NULL
    AND "refreshGeneration" IS NULL
  )
  OR
  (
    "refreshCookieSlot" IS NOT NULL
    AND "refreshGeneration" IS NOT NULL
    AND "refreshGeneration" >= 0
  )
);

ALTER TABLE "AuthSession"
ADD CONSTRAINT "AuthSession_context_authority_valid"
CHECK (
  NOT "isContextAuthoritative"
  OR
  (
    "browserContextId" IS NOT NULL
    AND "refreshCookieSlot" IS NOT NULL
    AND "refreshGeneration" IS NOT NULL
    AND "creationOperationId" IS NOT NULL
  )
);

CREATE UNIQUE INDEX "AuthSession_one_authoritative_per_context"
ON "AuthSession" ("browserContextId")
WHERE
  "browserContextId" IS NOT NULL
  AND "isContextAuthoritative" = true;


-- Historical refresh metadata invariants.

ALTER TABLE "AuthRefreshTokenHistory"
ADD CONSTRAINT "AuthRefreshTokenHistory_metadata_valid"
CHECK (
  (
    "refreshCookieSlot" IS NULL
    AND "refreshGeneration" IS NULL
    AND "rotationOperationId" IS NULL
  )
  OR
  (
    "refreshCookieSlot" IS NOT NULL
    AND "refreshGeneration" IS NOT NULL
    AND "refreshGeneration" >= 0
    AND "rotationOperationId" IS NOT NULL
  )
);


-- Google credential metadata invariants.

ALTER TABLE "AuthGoogleChallenge"
ADD CONSTRAINT "AuthGoogleChallenge_operation_slot_valid"
CHECK (
  ("operationId" IS NULL AND "cookieSlot" IS NULL)
  OR
  ("operationId" IS NOT NULL AND "cookieSlot" IS NOT NULL)
);

ALTER TABLE "AuthGoogleEnrollment"
ADD CONSTRAINT "AuthGoogleEnrollment_operation_slot_valid"
CHECK (
  ("operationId" IS NULL AND "cookieSlot" IS NULL)
  OR
  ("operationId" IS NOT NULL AND "cookieSlot" IS NOT NULL)
);

COMMIT;
