
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."AuctionTeam" t
    JOIN public."Auction" a ON a."id" = t."auctionId"
    WHERE a."format" = 'CUSTOM_RETENTION'
      AND a."mode" = 'EXISTING_LEAGUE'
      AND t."retentionInitializedAt" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Existing finalized custom retention requires review';
  END IF;
END;
$$;

ALTER TABLE public."AuctionTeam"
ADD COLUMN "retentionPurseAdjustment"
DECIMAL(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public."AuctionTeam"
ADD CONSTRAINT "AuctionTeam_retention_adjustment_check"
CHECK (
  "retentionPurseAdjustment" >= 0
  AND "retentionPurseAdjustment" <> 'NaN'::numeric
  AND (
    "retentionPurseAdjustment" = 0
    OR "retentionInitializedAt" IS NOT NULL
  )
);

CREATE FUNCTION public.auction_protect_custom_retention_finance()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  r public."AuctionRulebook"%ROWTYPE;
  salary_total numeric;
  retained_count bigint;
  invalid_count bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
       AND EXISTS (
         SELECT 1 FROM public."Auction" x
         WHERE x."id" = OLD."auctionId"
           AND x."format" = 'CUSTOM_RETENTION'
           AND x."mode" = 'EXISTING_LEAGUE'
       )
    THEN
      RAISE EXCEPTION 'Custom retention auction identity is immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT * INTO a
  FROM public."Auction"
  WHERE "id" = NEW."auctionId";

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF a."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
     OR a."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
  THEN
    IF NEW."retentionPurseAdjustment" <> 0 THEN
      RAISE EXCEPTION 'Retention adjustment is not permitted for this format'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."retentionInitializedAt" IS NOT NULL THEN
      IF NEW."retentionInitializedAt"
           IS DISTINCT FROM OLD."retentionInitializedAt"
         OR NEW."retentionDeduction"
           IS DISTINCT FROM OLD."retentionDeduction"
         OR NEW."retentionPurseAdjustment"
           IS DISTINCT FROM OLD."retentionPurseAdjustment"
         OR NEW."totalPurse" IS DISTINCT FROM OLD."totalPurse"
         OR NEW."teamCode" IS DISTINCT FROM OLD."teamCode"
         OR NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
         OR (
           a."status" = 'DRAFT'
           AND NEW."remainingPurse" IS DISTINCT FROM OLD."remainingPurse"
         )
      THEN
        RAISE EXCEPTION 'Finalized custom retention finance is immutable'
          USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END IF;
  END IF;

  IF NEW."retentionInitializedAt" IS NULL THEN
    IF NEW."retentionPurseAdjustment" <> 0 THEN
      RAISE EXCEPTION 'Uninitialized retention adjustment'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  SELECT * INTO a
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF a."status" IS DISTINCT FROM 'DRAFT'
     OR a."phase" IS DISTINCT FROM 'IDLE'
     OR a."configurationLockedAt" IS NULL
     OR a."queueFinalizedAt" IS NOT NULL
     OR a."hostUserId" IS NULL
     OR NEW."retentionInitializedAt" < a."configurationLockedAt"
     OR NOT COALESCE(a."selectedTeams" ? NEW."teamCode", false)
  THEN
    RAISE EXCEPTION 'Invalid custom retention finalization state'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO r
  FROM public."AuctionRulebook"
  WHERE "id" = a."rulebookId";

  IF NOT FOUND
     OR r."format" IS DISTINCT FROM a."format"
     OR r."leagueId" IS DISTINCT FROM a."leagueId"
     OR r."season" IS DISTINCT FROM a."season"
     OR r."verifiedAt" IS NULL
     OR NOT COALESCE(r."contentDigest" ~ '^[0-9a-f]{64}$', false)
     OR r."maximumSquadSize" IS NULL
     OR r."teamPurse" IS DISTINCT FROM NEW."totalPurse"
  THEN
    RAISE EXCEPTION 'Invalid bound retention rulebook purse'
      USING ERRCODE = '23514';
  END IF;

  SELECT COUNT(*),
         COALESCE(SUM("salary"), 0),
         COUNT(*) FILTER (
           WHERE "salary" IS NULL
              OR "salary" <= 0
              OR "salary" = 'NaN'::numeric
              OR "purseDeduction" IS DISTINCT FROM "salary"
         )
  INTO retained_count, salary_total, invalid_count
  FROM public."AuctionRetainedPlayer"
  WHERE "auctionId" = NEW."auctionId"
    AND "teamId" = NEW."id";

  IF invalid_count <> 0
     OR retained_count > r."maximumSquadSize"
     OR NEW."retentionPurseAdjustment" < 0
     OR (
       retained_count = 0
       AND NEW."retentionPurseAdjustment" <> 0
     )
     OR NEW."retentionDeduction"
          IS DISTINCT FROM salary_total + NEW."retentionPurseAdjustment"
     OR NEW."retentionDeduction" > NEW."totalPurse"
     OR NEW."remainingPurse"
          IS DISTINCT FROM NEW."totalPurse" - NEW."retentionDeduction"
     OR NEW."remainingPurse" < 0
  THEN
    RAISE EXCEPTION 'Custom retention purse ledger mismatch'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionTeam_protect_custom_retention_finance"
BEFORE INSERT OR UPDATE OF
  "auctionId",
  "teamCode",
  "totalPurse",
  "remainingPurse",
  "retentionDeduction",
  "retentionPurseAdjustment",
  "retentionInitializedAt"
ON public."AuctionTeam"
FOR EACH ROW
EXECUTE FUNCTION public.auction_protect_custom_retention_finance();
