BEGIN;

-- CreateEnum
CREATE TYPE "AuthLoginAttemptStatus" AS ENUM (
    'RESERVED',
    'FAILED'
);

-- CreateTable
CREATE TABLE "AuthLoginThrottle" (
    "key" VARCHAR(72) NOT NULL,
    "sequence" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthLoginThrottle_pkey"
        PRIMARY KEY ("key"),

    CONSTRAINT "AuthLoginThrottle_key_format_check"
        CHECK (
            "key" COLLATE "C" ~
            '^account:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
            OR
            "key" COLLATE "C" ~
            '^unknown:[0-9a-f]{64}$'
        ),

    CONSTRAINT "AuthLoginThrottle_sequence_check"
        CHECK ("sequence" >= 0)
);

-- CreateTable
CREATE TABLE "AuthLoginAttempt" (
    "id" UUID NOT NULL,
    "throttleKey" VARCHAR(72) NOT NULL,
    "status" "AuthLoginAttemptStatus" NOT NULL DEFAULT 'RESERVED',
    "createdAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "failedAt" TIMESTAMP(3),
    "failureSequence" BIGINT,

    CONSTRAINT "AuthLoginAttempt_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "AuthLoginAttempt_state_check"
        CHECK (
            (
                "status" = 'RESERVED'
                AND "failedAt" IS NULL
                AND "failureSequence" IS NULL
                AND "expiresAt" =
                    "createdAt" + INTERVAL '60 seconds'
            )
            OR
            (
                "status" = 'FAILED'
                AND "failedAt" IS NOT NULL
                AND "failureSequence" IS NOT NULL
                AND "failureSequence" > 0
                AND "failedAt" >= "createdAt"
                AND "failedAt" <
                    "createdAt" + INTERVAL '60 seconds'
                AND "expiresAt" =
                    "failedAt" + INTERVAL '15 minutes'
            )
        )
);

-- CreateIndex
CREATE INDEX "AuthLoginThrottle_updatedAt_idx"
    ON "AuthLoginThrottle"("updatedAt");

CREATE INDEX "AuthLoginAttempt_throttleKey_status_expiresAt_idx"
    ON "AuthLoginAttempt"("throttleKey", "status", "expiresAt");

CREATE INDEX "AuthLoginAttempt_expiresAt_idx"
    ON "AuthLoginAttempt"("expiresAt");

CREATE UNIQUE INDEX "AuthLoginAttempt_throttleKey_failureSequence_key"
    ON "AuthLoginAttempt"("throttleKey", "failureSequence");

-- AddForeignKey
ALTER TABLE "AuthLoginAttempt"
    ADD CONSTRAINT "AuthLoginAttempt_throttleKey_fkey"
    FOREIGN KEY ("throttleKey")
    REFERENCES "AuthLoginThrottle"("key")
    ON DELETE CASCADE
    ON UPDATE CASCADE;

COMMIT;
