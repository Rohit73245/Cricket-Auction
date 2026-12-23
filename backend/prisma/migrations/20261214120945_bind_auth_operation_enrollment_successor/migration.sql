BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE "AuthOperation"
ADD COLUMN "successorOperationId" UUID;

CREATE UNIQUE INDEX "AuthOperation_successorOperationId_key"
ON "AuthOperation" ("successorOperationId");

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_successorOperationId_fkey"
FOREIGN KEY ("successorOperationId")
REFERENCES "AuthOperation" ("id")
ON DELETE RESTRICT
ON UPDATE RESTRICT
DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_enrollment_handoff_valid"
CHECK (
  (
    "status" <> 'HANDED_OFF'
    AND "successorOperationId" IS NULL
  )
  OR
  (
    "status" = 'HANDED_OFF'
    AND "kind" = 'GOOGLE_LOGIN'
    AND "successorOperationId" IS NOT NULL
    AND "successorOperationId" <> "id"
    AND "contextId" IS NOT NULL
    AND "credentialConfirmedAt" IS NOT NULL
    AND "resolvedAt" IS NOT NULL
    AND "resolvedAt" >= "credentialConfirmedAt"
    AND "resolvedAt" < "expiresAt"
    AND "processingDeadlineAt" IS NULL
    AND "userId" IS NULL
    AND "sessionId" IS NULL
    AND "accountCommittedAt" IS NULL
    AND "committedAt" IS NULL
    AND "acknowledgedAt" IS NULL
  )
);

COMMIT;
