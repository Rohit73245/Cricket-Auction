BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE "AuthSession"
ADD COLUMN "authorityReleasedAtRevision" BIGINT;

ALTER TABLE "AuthSession"
ADD CONSTRAINT "AuthSession_authority_release_evidence_valid"
CHECK (
  "authorityReleasedAtRevision" IS NULL
  OR (
    "authorityReleasedAtRevision" > 0
    AND "browserContextId" IS NOT NULL
    AND "revokedAt" IS NOT NULL
    AND "isContextAuthoritative" = FALSE
  )
);

COMMIT;
