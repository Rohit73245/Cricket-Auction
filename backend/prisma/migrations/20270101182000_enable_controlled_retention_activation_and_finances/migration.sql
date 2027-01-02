BEGIN;

-- Narrowly scoped activation guard replacement.
-- Preserves FRESH_SQUAD activation fence and legacy behavior identically.
CREATE OR REPLACE FUNCTION public.auction_block_unimplemented_activation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  v_team_count bigint;
  v_player_count bigint;
  v_retained_count bigint;
  v_alloc_count bigint;
  v_min_order integer;
  v_max_order integer;
  v_rb public."AuctionRulebook"%ROWTYPE;
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."format" = 'FRESH_SQUAD' AND NEW."status" IN ('ACTIVE', 'COMPLETED') THEN
    RAISE EXCEPTION 'Formatted auction activation is not enabled'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."status" NOT IN ('ACTIVE', 'COMPLETED') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Formatted auction cannot be inserted directly as ACTIVE or COMPLETED'
      USING ERRCODE = '23514';
  END IF;

  -- Distinguish legitimate PAUSED -> ACTIVE resume from initial activation.
  IF OLD."status" = 'PAUSED' AND NEW."status" = 'ACTIVE' THEN
    IF NEW."format" NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
       OR NEW."configurationLockedAt" IS NULL
       OR NEW."queueFinalizedAt" IS NULL
       OR NEW."emergencyPausedAt" IS NOT NULL
       OR NEW."emergencyPauseRemainingMs" IS NOT NULL
       OR NEW."emergencyPausePhase" IS NOT NULL
       OR NEW."emergencyPausePlayerId" IS NOT NULL
       OR NEW."finalReviewStartedAt" IS NOT NULL
       OR NEW."finalReviewEndsAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid retention auction resume state'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- Allow ACTIVE -> COMPLETED only from FINAL_REVIEW with no pending RTM or pause.
  IF OLD."status" = 'ACTIVE' AND NEW."status" = 'COMPLETED' THEN
    IF NEW."format" NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
       OR OLD."phase" IS DISTINCT FROM 'FINAL_REVIEW'
       OR NEW."phase" IS DISTINCT FROM 'FINISHED'
       OR NEW."emergencyPausedAt" IS NOT NULL
       OR EXISTS (
         SELECT 1 FROM public."AuctionCustomRetentionRtmDecision"
         WHERE "auctionId" = NEW.id AND "settledAt" IS NULL
       )
    THEN
      RAISE EXCEPTION 'Invalid retention auction completion transition'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- Initial activation: strictly DRAFT -> ACTIVE only.
  IF OLD."status" IS DISTINCT FROM 'DRAFT' OR NEW."status" IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Formatted auction status transition not permitted'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."format" = 'OFFICIAL_RETENTION' AND NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE' THEN
    RAISE EXCEPTION 'Invalid OFFICIAL_RETENTION mode'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."format" = 'CUSTOM_RETENTION' AND NEW."mode" NOT IN ('EXISTING_LEAGUE', 'CUSTOM') THEN
    RAISE EXCEPTION 'Invalid CUSTOM_RETENTION mode'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."hostUserId" IS NULL
     OR NEW."configurationLockedAt" IS NULL
     OR NEW."queueFinalizedAt" IS NULL
     OR NEW."queueFinalizedAt" < NEW."configurationLockedAt"
     OR NEW."queueMode" IS NULL
     OR NEW."phase" IS DISTINCT FROM 'IDLE'
     OR NEW."emergencyPausedAt" IS NOT NULL
     OR NEW."emergencyPauseRemainingMs" IS NOT NULL
     OR NEW."emergencyPausePhase" IS NOT NULL
     OR NEW."emergencyPausePlayerId" IS NOT NULL
     OR NEW."finalReviewStartedAt" IS NOT NULL
     OR NEW."finalReviewEndsAt" IS NOT NULL
  THEN
    RAISE EXCEPTION 'Retention auction incomplete or contains invalid pre-activation state'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."mode" = 'EXISTING_LEAGUE' THEN
    IF NEW."rulebookId" IS NULL OR NEW."datasetId" IS NULL THEN
      RAISE EXCEPTION 'Missing bound rulebook or dataset snapshot'
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_rb
    FROM public."AuctionRulebook"
    WHERE id = NEW."rulebookId"
      AND "verifiedAt" IS NOT NULL
      AND "contentDigest" ~ '^[0-9a-f]{64}$';

    IF NOT FOUND
       OR v_rb."format" IS DISTINCT FROM NEW."format"
       OR v_rb."leagueId" IS DISTINCT FROM NEW."leagueId"
       OR v_rb."season" IS DISTINCT FROM NEW."season"
    THEN
      RAISE EXCEPTION 'Invalid or unverified bound rulebook snapshot'
        USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public."AuctionDataset" d
      WHERE d.id = NEW."datasetId"
        AND d."verifiedAt" IS NOT NULL
        AND d."contentDigest" ~ '^[0-9a-f]{64}$'
        AND d."leagueId" = NEW."leagueId"
        AND d."season" = NEW."season"
        AND (
          (NEW."format" = 'OFFICIAL_RETENTION' AND d."officialRetentionReady" IS TRUE)
          OR (NEW."format" = 'CUSTOM_RETENTION' AND d."customRetentionReady" IS TRUE)
        )
    ) THEN
      RAISE EXCEPTION 'Invalid or unverified bound dataset snapshot'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."format" = 'CUSTOM_RETENTION' AND NOT EXISTS (
      SELECT 1 FROM public."AuctionExistingLeagueRetentionState" s
      WHERE s."auctionId" = NEW.id
    ) THEN
      RAISE EXCEPTION 'Missing Existing League retention provenance state'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1
      FROM public."AuctionCustomRetentionFinalizationProvenance" f
      WHERE f."auctionId" = NEW.id
        AND f.payload->>'auctionId' = NEW.id::text
        AND f.payload ? 'minimumSquadSize'
        AND f.payload ? 'bidIncrements'
        AND (NOT (f.payload ? 'maximumOverseasPlayers')
             OR f.payload->'maximumOverseasPlayers' = 'null'::jsonb)
    ) THEN
      RAISE EXCEPTION 'Custom Retention missing authoritative persisted live rules'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT pg_catalog.count(*) INTO v_team_count
  FROM public."AuctionTeam"
  WHERE "auctionId" = NEW.id;

  IF v_team_count < 2
     OR EXISTS (
       SELECT 1
       FROM public."AuctionTeam" t
       WHERE t."auctionId" = NEW.id
         AND (
           t."retentionInitializedAt" IS DISTINCT FROM NEW."configurationLockedAt"
           OR (NEW."format" = 'CUSTOM_RETENTION' AND t."ownerUserId" IS NULL)
           OR t."remainingPurse" < 0
           OR t."remainingPurse" = 'NaN'::numeric
           OR t."totalPurse" IS DISTINCT FROM (t."retentionDeduction" + t."remainingPurse")
           OR t."squadCompletedAt" IS NOT NULL
         )
     )
  THEN
    RAISE EXCEPTION 'Retention teams incomplete or financially inconsistent'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*), pg_catalog.min("queueOrder"), pg_catalog.max("queueOrder")
  INTO v_player_count, v_min_order, v_max_order
  FROM public."AuctionPlayer"
  WHERE "auctionId" = NEW.id;

  SELECT pg_catalog.count(*) INTO v_retained_count
  FROM public."AuctionRetainedPlayer"
  WHERE "auctionId" = NEW.id;

  SELECT pg_catalog.count(*) INTO v_alloc_count
  FROM public."AuctionPlayerAllocation"
  WHERE "auctionId" = NEW.id;

  IF v_player_count = 0
     OR v_min_order IS DISTINCT FROM 1
     OR v_max_order IS DISTINCT FROM v_player_count
     OR v_alloc_count <> (v_player_count + v_retained_count)
     OR EXISTS (
       SELECT 1 FROM public."AuctionPlayer"
       WHERE "auctionId" = NEW.id
         AND (status IS DISTINCT FROM 'QUEUED' OR "teamId" IS NOT NULL OR "soldPrice" IS NOT NULL)
     )
     OR EXISTS (
       SELECT 1 FROM public."Bid" WHERE "auctionId" = NEW.id
     )
     OR EXISTS (
       SELECT 1
       FROM public."AuctionRetainedPlayer" rp
       JOIN public."AuctionPlayer" ap
         ON ap."auctionId" = rp."auctionId" AND ap."playerId" = rp."playerId"
       WHERE rp."auctionId" = NEW.id
     )
  THEN
    RAISE EXCEPTION 'Retention queue or allocation inconsistent at activation'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- Complete retention finance protection helper:
-- Exact reconciliation of totalPurse = retentionDeduction + soldSpend + remainingPurse
-- on every finalized retention team update.
CREATE FUNCTION public.auction_reconcile_retention_team_purse()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  a public."Auction"%ROWTYPE;
  v_sold numeric;
BEGIN
  SELECT * INTO a
  FROM public."Auction"
  WHERE id = NEW."auctionId";

  IF NOT FOUND
     OR a.format NOT IN ('OFFICIAL_RETENTION', 'CUSTOM_RETENTION')
     OR OLD."retentionInitializedAt" IS NULL
  THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(pg_catalog.sum("soldPrice"), 0)
    INTO v_sold
  FROM public."AuctionPlayer"
  WHERE "auctionId" = NEW."auctionId"
    AND "teamId" = NEW.id
    AND status = 'SOLD';

  IF NEW."remainingPurse" < 0
     OR NEW."remainingPurse" = 'NaN'::numeric
     OR NEW."totalPurse" IS DISTINCT FROM (NEW."retentionDeduction" + v_sold + NEW."remainingPurse")
  THEN
    RAISE EXCEPTION 'Retention team purse reconciliation failed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE CONSTRAINT TRIGGER "AuctionTeam_reconcile_retention_purse"
AFTER UPDATE OF "remainingPurse", "retentionDeduction", "totalPurse"
ON public."AuctionTeam"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public.auction_reconcile_retention_team_purse();

COMMIT;
