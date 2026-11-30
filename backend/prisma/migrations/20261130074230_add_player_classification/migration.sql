-- CreateEnum
CREATE TYPE "PlayerClassification" AS ENUM ('CAPPED', 'UNCAPPED', 'ASSOCIATE');

-- AlterTable
ALTER TABLE "LeagueAuctionPlayer" ADD COLUMN     "classification" "PlayerClassification";
