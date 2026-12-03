-- CreateEnum
CREATE TYPE "AuctionSetAssignmentSource" AS ENUM ('OFFICIAL', 'MOCK_RETAINED', 'MOCK_ADJUSTMENT');

-- AlterTable
ALTER TABLE "AuctionPlayer" ADD COLUMN     "setAssignmentSource" "AuctionSetAssignmentSource",
ADD COLUMN     "setCode" TEXT,
ADD COLUMN     "setNumber" INTEGER;

-- AlterTable
ALTER TABLE "LeagueAuctionPlayer" ADD COLUMN     "officialSerial" INTEGER,
ADD COLUMN     "officialSetCode" TEXT,
ADD COLUMN     "officialSetNumber" INTEGER,
ADD COLUMN     "setAssignmentSource" "AuctionSetAssignmentSource",
ADD COLUMN     "setCode" TEXT,
ADD COLUMN     "setNumber" INTEGER;
