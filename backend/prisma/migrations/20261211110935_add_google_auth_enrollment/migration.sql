-- CreateEnum
CREATE TYPE "GoogleEnrollmentEmailOwnership" AS ENUM (
    'GOOGLE_AUTHORITATIVE',
    'LOCAL_VERIFICATION_REQUIRED'
);

-- CreateTable
CREATE TABLE "AuthGoogleEnrollment" (
    "id" UUID NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "browserBindingHash" VARCHAR(64) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "emailOwnership" "GoogleEnrollmentEmailOwnership" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "AuthGoogleEnrollment_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "AuthGoogleEnrollment_tokenHash_check"
        CHECK (
            length("tokenHash") = 64
            AND "tokenHash" COLLATE "C" ~ '^[0-9a-f]{64}$'
        ),

    CONSTRAINT "AuthGoogleEnrollment_browserBindingHash_check"
        CHECK (
            length("browserBindingHash") = 64
            AND "browserBindingHash" COLLATE "C" ~ '^[0-9a-f]{64}$'
        ),

    CONSTRAINT "AuthGoogleEnrollment_subject_check"
        CHECK (
            length("subject") BETWEEN 1 AND 255
            AND "subject" COLLATE "C" ~ '^[!-~]+$'
        ),

    CONSTRAINT "AuthGoogleEnrollment_email_check"
        CHECK (
            length("email") BETWEEN 3 AND 254
            AND "email" COLLATE "C" ~ '^[!-~]+$'
            AND "email" = lower("email" COLLATE "C")
            AND position('@' IN "email") > 1
            AND right("email", 1) <> '@'
            AND position('"' IN "email") = 0
        ),

    CONSTRAINT "AuthGoogleEnrollment_expiry_check"
        CHECK (
            "expiresAt" > "createdAt"
            AND "expiresAt" <=
                "createdAt" + INTERVAL '5 minutes'
        ),

    CONSTRAINT "AuthGoogleEnrollment_consumption_check"
        CHECK (
            "consumedAt" IS NULL
            OR (
                "consumedAt" >= "createdAt"
                AND "consumedAt" < "expiresAt"
            )
        )
);

-- CreateIndex
CREATE UNIQUE INDEX "AuthGoogleEnrollment_tokenHash_key"
    ON "AuthGoogleEnrollment"("tokenHash");

-- CreateIndex
CREATE INDEX "AuthGoogleEnrollment_expiresAt_idx"
    ON "AuthGoogleEnrollment"("expiresAt");
