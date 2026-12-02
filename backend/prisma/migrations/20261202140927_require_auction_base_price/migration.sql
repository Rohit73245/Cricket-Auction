BEGIN;

-- Backfill missing Existing League auction prices.
UPDATE "AuctionPlayer" ap
SET "basePrice" = l."basePrice"
FROM "Auction" a, "LeagueAuctionPlayer" l
WHERE ap."auctionId" = a.id
  AND ap."playerId" = l."playerId"
  AND a.mode = 'EXISTING_LEAGUE'
  AND a."leagueId" = l."leagueId"
  AND a.season = l.season
  AND l.verified = true
  AND l."basePrice" > 0
  AND ap."basePrice" IS NULL;

-- Stop if any missing or invalid prices remain.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "AuctionPlayer"
        WHERE "basePrice" IS NULL OR "basePrice" <= 0
    ) THEN
        RAISE EXCEPTION 'Missing or invalid auction base prices remain.';
    END IF;
END $$;

-- Require an auction-specific base price.
ALTER TABLE "AuctionPlayer"
ALTER COLUMN "basePrice" SET NOT NULL;

-- Prevent zero or negative auction base prices.
ALTER TABLE "AuctionPlayer"
ADD CONSTRAINT "AuctionPlayer_basePrice_positive"
CHECK ("basePrice" > 0);

COMMIT;
