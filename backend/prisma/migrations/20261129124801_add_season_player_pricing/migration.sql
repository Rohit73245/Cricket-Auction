-- CreateEnum
CREATE TYPE "AuctionPriceSource" AS ENUM ('OFFICIAL', 'RETAINED_FALLBACK');

-- AlterTable
ALTER TABLE "LeagueAuctionPlayer" ADD COLUMN     "isCapped" BOOLEAN,
ADD COLUMN     "isRetained" BOOLEAN,
ADD COLUMN     "priceSource" "AuctionPriceSource";
