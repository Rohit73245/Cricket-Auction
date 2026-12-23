BEGIN;

INSERT INTO "LeagueRules" (
  "id", "leagueId", "rulesSourceSeason",
  "currency", "teamPurse", "minimumSquadSize",
  "maximumSquadSize", "verified", "updatedAt"
)
VALUES (
  '19000000-0000-4000-8000-000000000001',
  'CP19_SYNTHETIC', '2026', 'INR',
  1250000000, 18, 25, true, CURRENT_TIMESTAMP
);

INSERT INTO "Player" (
  "id", "name", "role", "nationality",
  "basePrice", "updatedAt"
)
SELECT
  ('19000000-0000-4000-8001-' ||
    lpad(n::text,12,'0'))::uuid,
  'Synthetic Player ' || n,
  (enum_range(NULL::"PlayerRole"))[1],
  'India',
  2000000,
  CURRENT_TIMESTAMP
FROM generate_series(1,4) AS n;

INSERT INTO "Auction" (
  "id", "name", "mode", "status", "phase",
  "leagueId", "season", "selectedTeams",
  "leagueRulesId", "updatedAt"
)
SELECT
  ('19000000-0000-4000-8002-' ||
    lpad(n::text,12,'0'))::uuid,
  'Synthetic Legacy Auction ' || n,
  'EXISTING_LEAGUE'::"AuctionMode",
  (ARRAY['DRAFT','ACTIVE','COMPLETED'])[n]::"AuctionStatus",
  (ARRAY['IDLE','BIDDING','FINISHED'])[n]::"AuctionPhase",
  'CP19_SYNTHETIC',
  '2026',
  '["AAA","BBB"]'::jsonb,
  '19000000-0000-4000-8000-000000000001',
  CURRENT_TIMESTAMP
FROM generate_series(1,3) AS n;

INSERT INTO "AuctionTeam" (
  "id", "auctionId", "teamCode", "teamName",
  "totalPurse", "remainingPurse", "updatedAt"
)
SELECT
  ('19000000-0000-4000-8003-' ||
    lpad(n::text,12,'0'))::uuid,
  ('19000000-0000-4000-8002-' ||
    lpad(n::text,12,'0'))::uuid,
  'AAA',
  'Synthetic Team',
  1250000000,
  CASE WHEN n=3 THEN 1247000000 ELSE 1250000000 END,
  CURRENT_TIMESTAMP
FROM generate_series(1,3) AS n;

INSERT INTO "AuctionPlayer" (
  "id", "auctionId", "playerId", "teamId",
  "status", "queueOrder", "basePrice", "soldPrice",
  "biddingStartedAt", "biddingEndsAt",
  "completedAt", "updatedAt"
)
SELECT
  ('19000000-0000-4000-8004-' ||
    lpad(n::text,12,'0'))::uuid,
  ('19000000-0000-4000-8002-' ||
    lpad(n::text,12,'0'))::uuid,
  ('19000000-0000-4000-8001-' ||
    lpad(n::text,12,'0'))::uuid,
  CASE WHEN n=3 THEN
    '19000000-0000-4000-8003-000000000003'::uuid
  ELSE NULL END,
  (ARRAY['QUEUED','LIVE','SOLD'])[n]::"PlayerAuctionStatus",
  1,
  2000000,
  CASE WHEN n=3 THEN 3000000 ELSE NULL END,
  CASE WHEN n=2 THEN CURRENT_TIMESTAMP ELSE NULL END,
  CASE WHEN n=2 THEN
    CURRENT_TIMESTAMP + interval '30 seconds'
  ELSE NULL END,
  CASE WHEN n=3 THEN CURRENT_TIMESTAMP ELSE NULL END,
  CURRENT_TIMESTAMP
FROM generate_series(1,3) AS n;

INSERT INTO "Bid" (
  "id", "auctionId", "auctionPlayerId",
  "teamId", "amount", "status"
)
SELECT
  ('19000000-0000-4000-8005-' ||
    lpad(n::text,12,'0'))::uuid,
  ('19000000-0000-4000-8002-' ||
    lpad(n::text,12,'0'))::uuid,
  ('19000000-0000-4000-8004-' ||
    lpad(n::text,12,'0'))::uuid,
  ('19000000-0000-4000-8003-' ||
    lpad(n::text,12,'0'))::uuid,
  3000000,
  'VALID'::"BidStatus"
FROM generate_series(2,3) AS n;

COMMIT;
