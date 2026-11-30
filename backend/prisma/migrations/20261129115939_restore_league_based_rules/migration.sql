/*
  Warnings:

  - A unique constraint covering the columns `[leagueId]` on the table `LeagueRules` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "LeagueRules_leagueId_rulesSourceSeason_key";

-- CreateIndex
CREATE UNIQUE INDEX "LeagueRules_leagueId_key" ON "LeagueRules"("leagueId");
