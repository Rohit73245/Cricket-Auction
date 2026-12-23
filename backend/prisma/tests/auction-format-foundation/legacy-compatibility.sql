BEGIN;

DO $test$
BEGIN
  ASSERT (SELECT count(*) FROM "Auction") = 3;
  ASSERT (SELECT count(*) FROM "AuctionTeam") = 3;
  ASSERT (SELECT count(*) FROM "AuctionPlayer") = 3;
  ASSERT (SELECT count(*) FROM "Bid") = 2;

  ASSERT NOT EXISTS (
    SELECT 1 FROM "Auction"
    WHERE "format" IS NOT NULL
       OR "datasetId" IS NOT NULL
       OR "rulebookId" IS NOT NULL
  );

  ASSERT NOT EXISTS (
    SELECT 1 FROM "AuctionTeam"
    WHERE "retentionDeduction" <> 0
       OR "retentionInitializedAt" IS NOT NULL
  );

  ASSERT (SELECT count(*) FROM "AuctionPlayerAllocation") = 0;
  ASSERT (SELECT count(*) FROM "AuctionRetainedPlayer") = 0;

  RAISE NOTICE 'Legacy defaults and allocation isolation: PASS';
END
$test$;

UPDATE "Auction"
SET "status"='ACTIVE', "phase"='BIDDING'
WHERE "id"='19000000-0000-4000-8002-000000000001';

UPDATE "AuctionPlayer"
SET "status"='LIVE',
    "biddingStartedAt"=CURRENT_TIMESTAMP,
    "biddingEndsAt"=CURRENT_TIMESTAMP + interval '30 seconds'
WHERE "id"='19000000-0000-4000-8004-000000000001';

INSERT INTO "Bid" (
  "id", "auctionId", "auctionPlayerId",
  "teamId", "amount", "status"
)
VALUES (
  '19000000-0000-4000-8005-000000000001',
  '19000000-0000-4000-8002-000000000001',
  '19000000-0000-4000-8004-000000000001',
  '19000000-0000-4000-8003-000000000001',
  3000000, 'VALID'
);

UPDATE "AuctionTeam"
SET "remainingPurse"="remainingPurse"-3000000
WHERE "id"='19000000-0000-4000-8003-000000000001';

UPDATE "AuctionPlayer"
SET "status"='SOLD',
    "soldPrice"=3000000,
    "teamId"='19000000-0000-4000-8003-000000000001',
    "completedAt"=CURRENT_TIMESTAMP
WHERE "id"='19000000-0000-4000-8004-000000000001';

UPDATE "Auction"
SET "status"='COMPLETED', "phase"='FINISHED'
WHERE "id"='19000000-0000-4000-8002-000000000001';

SET CONSTRAINTS ALL IMMEDIATE;

DO $test$
BEGIN
  ASSERT (
    SELECT "remainingPurse" FROM "AuctionTeam"
    WHERE "id"='19000000-0000-4000-8003-000000000001'
  ) = 1247000000;

  ASSERT (
    SELECT "status"::text FROM "AuctionPlayer"
    WHERE "id"='19000000-0000-4000-8004-000000000001'
  ) = 'SOLD';

  ASSERT (
    SELECT "status"::text FROM "Auction"
    WHERE "id"='19000000-0000-4000-8002-000000000001'
  ) = 'COMPLETED';

  ASSERT (SELECT count(*) FROM "Bid") = 3;
  ASSERT (SELECT count(*) FROM "AuctionPlayerAllocation") = 0;

  RAISE NOTICE 'Legacy lifecycle and settlement compatibility: PASS';
END
$test$;

ROLLBACK;
