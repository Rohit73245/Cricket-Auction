-- CreateTable
CREATE TABLE "LeagueAuctionPlayer" (
    "id" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "leagueId" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "basePrice" DECIMAL(12,2) NOT NULL,
    "sourceName" TEXT,
    "sourceUrl" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeagueAuctionPlayer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LeagueAuctionPlayer_leagueId_season_idx" ON "LeagueAuctionPlayer"("leagueId", "season");

-- CreateIndex
CREATE UNIQUE INDEX "LeagueAuctionPlayer_playerId_leagueId_season_key" ON "LeagueAuctionPlayer"("playerId", "leagueId", "season");

-- AddForeignKey
ALTER TABLE "LeagueAuctionPlayer" ADD CONSTRAINT "LeagueAuctionPlayer_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
