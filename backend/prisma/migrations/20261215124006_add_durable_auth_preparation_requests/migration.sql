BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE TYPE "AuthPreparationRequestStatus"
AS ENUM ('PREPARED', 'CANCELLED');

CREATE TABLE "AuthPreparationRequest" (
    "contextId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "contextRevision" BIGINT NOT NULL,
    "kind" "AuthOperationKind" NOT NULL,
    "status" "AuthPreparationRequestStatus" NOT NULL,
    "operationId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "AuthPreparationRequest_pkey"
        PRIMARY KEY ("contextId", "requestId"),

    CONSTRAINT "AuthPreparationRequest_revision_valid"
        CHECK ("contextRevision" >= 1),

    CONSTRAINT "AuthPreparationRequest_kind_valid"
        CHECK ("kind" IN (
            'EMAIL_LOGIN',
            'GOOGLE_CHALLENGE',
            'GOOGLE_LOGIN',
            'SESSION_REFRESH',
            'SESSION_RESTORE'
        )),

    CONSTRAINT "AuthPreparationRequest_outcome_valid"
        CHECK (
            (
                "status" = 'PREPARED'
                AND "operationId" IS NOT NULL
                AND "cancelledAt" IS NULL
            )
            OR
            (
                "status" = 'CANCELLED'
                AND "cancelledAt" IS NOT NULL
                AND "cancelledAt" >= "createdAt"
            )
        )
);

CREATE UNIQUE INDEX "AuthPreparationRequest_operationId_key"
ON "AuthPreparationRequest" ("operationId");

CREATE INDEX "AuthPreparationRequest_contextId_contextRevision_idx"
ON "AuthPreparationRequest" ("contextId", "contextRevision");

ALTER TABLE "AuthPreparationRequest"
ADD CONSTRAINT "AuthPreparationRequest_contextId_fkey"
FOREIGN KEY ("contextId")
REFERENCES "AuthBrowserContext" ("id")
ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "AuthPreparationRequest"
ADD CONSTRAINT "AuthPreparationRequest_operationId_fkey"
FOREIGN KEY ("operationId")
REFERENCES "AuthOperation" ("id")
ON DELETE RESTRICT ON UPDATE RESTRICT;

COMMIT;
