BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE "AuthGoogleChallenge"
ADD COLUMN "consumptionOperationId" UUID;

CREATE UNIQUE INDEX
  "AuthGoogleChallenge_consumptionOperationId_key"
ON "AuthGoogleChallenge" ("consumptionOperationId");

ALTER TABLE "AuthGoogleChallenge"
ADD CONSTRAINT
  "AuthGoogleChallenge_consumptionOperationId_fkey"
FOREIGN KEY ("consumptionOperationId")
REFERENCES "AuthOperation" ("id")
ON DELETE RESTRICT
ON UPDATE RESTRICT;

ALTER TABLE "AuthGoogleChallenge"
ADD CONSTRAINT
  "AuthGoogleChallenge_consumption_binding_check"
CHECK (
  "consumptionOperationId" IS NULL
  OR (
    "operationId" IS NOT NULL
    AND "cookieSlot" IS NOT NULL
    AND "consumedAt" IS NOT NULL
    AND "consumptionOperationId" <> "operationId"
  )
);

COMMIT;
