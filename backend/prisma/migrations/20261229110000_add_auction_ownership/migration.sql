BEGIN;

CREATE TYPE "AuctionMembershipRole" AS ENUM (
    'CO_HOST',
    'SPECTATOR'
);

ALTER TABLE "Auction"
ADD COLUMN "hostUserId" UUID;

ALTER TABLE "AuctionTeam"
ADD COLUMN "ownerUserId" UUID;

CREATE TABLE "AuctionMembership" (
    "auctionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "AuctionMembershipRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuctionMembership_pkey"
        PRIMARY KEY ("auctionId", "userId")
);

CREATE INDEX "Auction_hostUserId_idx"
ON "Auction"("hostUserId");

CREATE INDEX "AuctionTeam_ownerUserId_idx"
ON "AuctionTeam"("ownerUserId");

CREATE INDEX "AuctionMembership_userId_idx"
ON "AuctionMembership"("userId");

ALTER TABLE "Auction"
ADD CONSTRAINT "Auction_hostUserId_fkey"
FOREIGN KEY ("hostUserId")
REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "AuctionTeam"
ADD CONSTRAINT "AuctionTeam_ownerUserId_fkey"
FOREIGN KEY ("ownerUserId")
REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "AuctionMembership"
ADD CONSTRAINT "AuctionMembership_auctionId_fkey"
FOREIGN KEY ("auctionId")
REFERENCES "Auction"("id")
ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "AuctionMembership"
ADD CONSTRAINT "AuctionMembership_userId_fkey"
FOREIGN KEY ("userId")
REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE RESTRICT;

COMMIT;
