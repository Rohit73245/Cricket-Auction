-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PlayerStatsSourceType" ADD VALUE 'T20';
ALTER TYPE "PlayerStatsSourceType" ADD VALUE 'SMAT';
ALTER TYPE "PlayerStatsSourceType" ADD VALUE 'VIJAY_HAZARE';
ALTER TYPE "PlayerStatsSourceType" ADD VALUE 'LIST_A';
ALTER TYPE "PlayerStatsSourceType" ADD VALUE 'ODI';

-- AlterTable
ALTER TABLE "PlayerSeasonStats" ADD COLUMN     "careerComplete" BOOLEAN NOT NULL DEFAULT false;
