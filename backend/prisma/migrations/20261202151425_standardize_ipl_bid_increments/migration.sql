BEGIN;

UPDATE "LeagueRules"
SET "bidIncrements" = '{"mode": "FIXED_EXACT", "source": "PLATFORM_STANDARDIZED_IPL", "tiers": [{"below": 10000000, "increment": 500000}, {"below": 20000000, "increment": 1000000}, {"below": 100000000, "increment": 2000000}], "aboveLastTier": {"mode": "FIXED", "increment": 2500000}}'::jsonb
WHERE "leagueId" = 'IPL';

COMMIT;
