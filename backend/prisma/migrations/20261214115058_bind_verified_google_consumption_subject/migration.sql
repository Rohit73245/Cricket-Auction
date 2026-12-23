BEGIN;

SET LOCAL lock_timeout = '3s';

-- Bind coordinated Google challenge consumption
-- to the exact verified Google subject.
ALTER TABLE "AuthGoogleChallenge"
ADD COLUMN "consumptionGoogleSubject" VARCHAR(255);

ALTER TABLE "AuthGoogleChallenge"
ADD CONSTRAINT "AuthGoogleChallenge_consumption_subject_check"
CHECK (
    (
        "consumptionOperationId" IS NULL
        AND "consumptionGoogleSubject" IS NULL
    )
    OR
    (
        "consumptionOperationId" IS NOT NULL
        AND "consumptionGoogleSubject" IS NOT NULL
        AND char_length("consumptionGoogleSubject")
            BETWEEN 1 AND 255
        AND ("consumptionGoogleSubject" COLLATE "C")
            !~ '[^!-~]'
    )
);

COMMIT;
