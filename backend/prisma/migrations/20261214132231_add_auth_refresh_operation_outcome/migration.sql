BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE TYPE "AuthRefreshOperationOutcome" AS ENUM (
  'REFRESH_ROTATED',
  'REFRESH_REPLAY_REVOKED'
);

ALTER TABLE "AuthOperation"
ADD COLUMN "refreshOutcome" "AuthRefreshOperationOutcome";

ALTER TABLE "AuthOperation"
ADD CONSTRAINT "AuthOperation_refresh_outcome_valid"
CHECK (
  "refreshOutcome" IS NULL
  OR
  (
    kind IN ('SESSION_REFRESH', 'SESSION_RESTORE')
    AND status IN (
      'COMMITTED',
      'ACKNOWLEDGED',
      'RECOVERY_REQUIRED',
      'RECOVERED'
    )
    AND "contextId" IS NOT NULL
    AND "expectedContextRevision" IS NOT NULL
    AND "userId" IS NOT NULL
    AND "sessionId" IS NOT NULL
    AND "credentialConfirmedAt" IS NOT NULL
    AND "committedAt" IS NOT NULL
    AND "committedAt" >= "credentialConfirmedAt"
    AND "committedAt" < "expiresAt"
    AND "accountCommittedAt" IS NULL
    AND "successorOperationId" IS NULL
  )
);

COMMIT;
