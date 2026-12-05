-- CreateEnum
CREATE TYPE "AuctionPhase" AS ENUM ('IDLE', 'SET_PREPARATION', 'BIDDING', 'UNSOLD_NOMINATION', 'FINISHED');

-- AlterTable
ALTER TABLE "Auction" ADD COLUMN     "phase" "AuctionPhase" NOT NULL DEFAULT 'IDLE';
