BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE "AuthGoogleChallenge"
ADD COLUMN "consumptionIdentityDigest" VARCHAR(64);

ALTER TABLE "AuthGoogleChallenge"
ADD CONSTRAINT "AuthGoogleChallenge_identity_digest_valid"
CHECK (
  "consumptionIdentityDigest" IS NULL
  OR (
    "consumptionOperationId" IS NOT NULL
    AND "consumptionGoogleSubject" IS NOT NULL
    AND "consumedAt" IS NOT NULL
    AND char_length("consumptionIdentityDigest") = 64
    AND "consumptionIdentityDigest" COLLATE "C"
      !~ '[^0-9a-f]'
  )
);

COMMIT;
