BEGIN;

ALTER TABLE "Auction"
ADD COLUMN "bidIncrements" JSONB;

UPDATE "Auction" a
SET "bidIncrements" = r."bidIncrements"
FROM "LeagueRules" r
WHERE a."leagueRulesId" = r.id
AND r."bidIncrements" IS NOT NULL;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "Auction" a
        JOIN "LeagueRules" r ON a."leagueRulesId" = r.id
        WHERE a."bidIncrements"
        IS DISTINCT FROM r."bidIncrements"
    ) THEN
        RAISE EXCEPTION 'Bidding configuration snapshot failed';
    END IF;
END $$;

COMMIT;
