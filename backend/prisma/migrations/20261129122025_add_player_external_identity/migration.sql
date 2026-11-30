-- CreateTable
CREATE TABLE "PlayerExternalIdentity" (
    "id" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,

    CONSTRAINT "PlayerExternalIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlayerExternalIdentity_playerId_idx" ON "PlayerExternalIdentity"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX "PlayerExternalIdentity_provider_externalId_key" ON "PlayerExternalIdentity"("provider", "externalId");

-- AddForeignKey
ALTER TABLE "PlayerExternalIdentity" ADD CONSTRAINT "PlayerExternalIdentity_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
