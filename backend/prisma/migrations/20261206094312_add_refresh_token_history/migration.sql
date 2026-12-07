BEGIN;

-- CreateTable
CREATE TABLE "AuthRefreshTokenHistory" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "consumedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthRefreshTokenHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AuthRefreshTokenHistory_tokenHash_key" ON "AuthRefreshTokenHistory"("tokenHash");

-- CreateIndex
CREATE INDEX "AuthRefreshTokenHistory_sessionId_idx" ON "AuthRefreshTokenHistory"("sessionId");

-- AddForeignKey
ALTER TABLE "AuthRefreshTokenHistory" ADD CONSTRAINT "AuthRefreshTokenHistory_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AuthSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Enforce canonical lowercase SHA-256 hash representation.
ALTER TABLE "AuthSession"
ADD CONSTRAINT "AuthSession_refreshTokenHash_format_check"
CHECK (
    "refreshTokenHash" COLLATE "C" ~ '^[0-9a-f]{64}$'
);

ALTER TABLE "AuthRefreshTokenHistory"
ADD CONSTRAINT "AuthRefreshTokenHistory_tokenHash_format_check"
CHECK (
    "tokenHash" COLLATE "C" ~ '^[0-9a-f]{64}$'
);

COMMIT;
