-- CreateTable
CREATE TABLE "AuthGoogleChallenge" (
    "id" UUID NOT NULL,
    "nonceHash" VARCHAR(64) NOT NULL,
    "browserBindingHash" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "AuthGoogleChallenge_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "AuthGoogleChallenge_nonceHash_check"
        CHECK (
            length("nonceHash") = 64
            AND "nonceHash" COLLATE "C" ~ '^[0-9a-f]{64}$'
        ),

    CONSTRAINT "AuthGoogleChallenge_browserBindingHash_check"
        CHECK (
            length("browserBindingHash") = 64
            AND "browserBindingHash" COLLATE "C" ~ '^[0-9a-f]{64}$'
        ),

    CONSTRAINT "AuthGoogleChallenge_expiry_check"
        CHECK (
            "expiresAt" > "createdAt"
            AND "expiresAt" <=
                "createdAt" + INTERVAL '5 minutes'
        ),

    CONSTRAINT "AuthGoogleChallenge_consumption_check"
        CHECK (
            "consumedAt" IS NULL
            OR (
                "consumedAt" >= "createdAt"
                AND "consumedAt" < "expiresAt"
            )
        )
);

-- CreateIndex
CREATE UNIQUE INDEX "AuthGoogleChallenge_nonceHash_key"
    ON "AuthGoogleChallenge"("nonceHash");

-- CreateIndex
CREATE INDEX "AuthGoogleChallenge_expiresAt_idx"
    ON "AuthGoogleChallenge"("expiresAt");
