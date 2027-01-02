BEGIN;

-- Permit the approved CUSTOM / FRESH_SQUAD combination
-- only while it is an uninitialized draft.
-- Preserve all existing format/reference check branches.

ALTER TABLE public."Auction"
  DROP CONSTRAINT "Auction_format_references_check",
  ADD CONSTRAINT "Auction_format_references_check"
  CHECK (
    ((((format IS NULL) AND ("rulebookId" IS NULL) AND ("datasetId" IS NULL)) OR ((format IS NOT NULL) AND (mode = 'EXISTING_LEAGUE'::"AuctionMode") AND ("leagueId" IS NOT NULL) AND (season IS NOT NULL) AND ("rulebookId" IS NOT NULL) AND ("datasetId" IS NOT NULL)) OR (((format = 'CUSTOM_RETENTION'::"AuctionFormat") AND (mode = 'CUSTOM'::"AuctionMode") AND ("leagueId" IS NULL) AND (season IS NULL) AND ("rulebookId" IS NULL) AND ("datasetId" IS NULL) AND ("leagueRulesId" IS NULL) AND ("hostUserId" IS NOT NULL) AND (status = 'DRAFT'::"AuctionStatus") AND (phase = 'IDLE'::"AuctionPhase") AND ("configurationLockedAt" IS NULL) AND ("queueFinalizedAt" IS NULL)) IS TRUE) OR (((format = 'CUSTOM_RETENTION'::"AuctionFormat") AND (mode = 'CUSTOM'::"AuctionMode") AND ("leagueId" IS NULL) AND (season IS NULL) AND ("rulebookId" IS NULL) AND ("datasetId" IS NULL) AND ("leagueRulesId" IS NULL) AND ("hostUserId" IS NOT NULL) AND ("configurationLockedAt" IS NOT NULL) AND ("queueMode" IS NOT NULL) AND (jsonb_typeof("selectedTeams") = 'array'::text) AND ("excludedPlayerIds" = '[]'::jsonb) AND ((("queueFinalizedAt" IS NULL) AND (status = 'DRAFT'::"AuctionStatus") AND (phase = 'IDLE'::"AuctionPhase")) OR (("queueFinalizedAt" IS NOT NULL) AND ("queueFinalizedAt" >= "configurationLockedAt") AND (((status = 'DRAFT'::"AuctionStatus") AND (phase = 'IDLE'::"AuctionPhase")) OR ((status = 'ACTIVE'::"AuctionStatus") AND (phase = ANY (ARRAY['IDLE'::"AuctionPhase", 'SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase", 'FINAL_REVIEW'::"AuctionPhase"]))) OR ((status = 'PAUSED'::"AuctionStatus") AND (phase = ANY (ARRAY['SET_PREPARATION'::"AuctionPhase", 'BIDDING'::"AuctionPhase"]))) OR ((status = 'COMPLETED'::"AuctionStatus") AND (phase = 'FINISHED'::"AuctionPhase")))))) IS TRUE)))
    OR ((
        format = 'FRESH_SQUAD'
        AND mode = 'CUSTOM'
        AND "leagueId" IS NULL
        AND season IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND status = 'DRAFT'
        AND phase = 'IDLE'
        AND "configurationLockedAt" IS NULL
        AND "queueFinalizedAt" IS NULL
        AND "selectedTeams" IS NULL
        AND "excludedPlayerIds" IS NULL
        AND "queueMode" IS NULL
        AND "bidIncrements" IS NULL
        AND "currentSetNumber" IS NULL
        AND "preparationEndsAt" IS NULL
) IS TRUE)
  );

CREATE OR REPLACE FUNCTION public.auction_validate_snapshot_references()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  selected_rulebook public."AuctionRulebook"%ROWTYPE;
  selected_dataset public."AuctionDataset"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN

    IF NEW."format" IS DISTINCT FROM OLD."format" THEN
      RAISE EXCEPTION
        'Auction format cannot change after creation'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."rulebookId" IS DISTINCT FROM OLD."rulebookId"
       OR NEW."datasetId" IS DISTINCT FROM OLD."datasetId"
    THEN
      RAISE EXCEPTION
        'Auction snapshot references cannot change'
        USING ERRCODE = '23514';
    END IF;

    -- Preserve existing legacy auction update behaviour.
    IF OLD."format" IS NULL THEN
      RETURN NEW;
    END IF;

    IF NEW."mode" IS DISTINCT FROM OLD."mode"
       OR NEW."leagueId" IS DISTINCT FROM OLD."leagueId"
       OR NEW."season" IS DISTINCT FROM OLD."season"
    THEN
      RAISE EXCEPTION
        'Formatted auction identity cannot change'
        USING ERRCODE = '23514';
    END IF;

    IF OLD."mode" = 'CUSTOM'
       AND OLD."format" = 'FRESH_SQUAD'
       AND NEW."hostUserId" IS DISTINCT FROM OLD."hostUserId"
    THEN
      RAISE EXCEPTION 'Custom Fresh Squad host identity is immutable'
        USING ERRCODE = '23514';
    END IF;

    -- References were validated at creation and are immutable.
    RETURN NEW;

  END IF;

  -- Legacy insertion remains compatible during foundation work.
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION
      'Formatted auctions must be created in DRAFT status'
      USING ERRCODE = '23514';
  END IF;



  IF NEW."mode" = 'CUSTOM'
     AND NEW."format" = 'FRESH_SQUAD'
  THEN
    IF NEW."leagueId" IS NOT NULL
       OR NEW."season" IS NOT NULL
       OR NEW."rulebookId" IS NOT NULL
       OR NEW."datasetId" IS NOT NULL
       OR NEW."leagueRulesId" IS NOT NULL
       OR NEW."hostUserId" IS NULL
       OR NEW."status" IS DISTINCT FROM 'DRAFT'
       OR NEW."phase" IS DISTINCT FROM 'IDLE'
       OR NEW."configurationLockedAt" IS NOT NULL
       OR NEW."queueFinalizedAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid fully customised Fresh Squad draft'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW."mode" = 'CUSTOM'
     AND NEW."format" = 'CUSTOM_RETENTION'
  THEN
    IF NEW."leagueId" IS NOT NULL
       OR NEW."season" IS NOT NULL
       OR NEW."rulebookId" IS NOT NULL
       OR NEW."datasetId" IS NOT NULL
       OR NEW."leagueRulesId" IS NOT NULL
       OR NEW."hostUserId" IS NULL
       OR NEW."status"::text IS DISTINCT FROM 'DRAFT'
       OR NEW."phase"::text IS DISTINCT FROM 'IDLE'
       OR NEW."configurationLockedAt" IS NOT NULL
       OR NEW."queueFinalizedAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid fully customised retention draft'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
     OR NEW."leagueId" IS NULL
     OR NEW."season" IS NULL
     OR NEW."rulebookId" IS NULL
     OR NEW."datasetId" IS NULL
  THEN
    RAISE EXCEPTION
      'Formatted auction requires complete snapshot references'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO selected_rulebook
  FROM public."AuctionRulebook"
  WHERE "id" = NEW."rulebookId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Auction rulebook does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF selected_rulebook."verifiedAt" IS NULL
     OR selected_rulebook."contentDigest" IS NULL
     OR selected_rulebook."leagueId"
          IS DISTINCT FROM NEW."leagueId"
     OR selected_rulebook."season"
          IS DISTINCT FROM NEW."season"
     OR selected_rulebook."format"
          IS DISTINCT FROM NEW."format"
  THEN
    RAISE EXCEPTION
      'Auction rulebook verification or identity mismatch'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO selected_dataset
  FROM public."AuctionDataset"
  WHERE "id" = NEW."datasetId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Auction dataset does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF selected_dataset."verifiedAt" IS NULL
     OR selected_dataset."contentDigest" IS NULL
     OR selected_dataset."leagueId"
          IS DISTINCT FROM NEW."leagueId"
     OR selected_dataset."season"
          IS DISTINCT FROM NEW."season"
  THEN
    RAISE EXCEPTION
      'Auction dataset verification or identity mismatch'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.auction_require_format_dataset_readiness()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  d public."AuctionDataset"%ROWTYPE;
BEGIN
  IF NEW."format" IS NULL THEN
    RETURN NEW;
  END IF;



  IF NEW."mode" = 'CUSTOM'
     AND NEW."format" = 'FRESH_SQUAD'
  THEN
    IF NEW."leagueId" IS NOT NULL
       OR NEW."season" IS NOT NULL
       OR NEW."rulebookId" IS NOT NULL
       OR NEW."datasetId" IS NOT NULL
       OR NEW."leagueRulesId" IS NOT NULL
       OR NEW."hostUserId" IS NULL
       OR NEW."status" IS DISTINCT FROM 'DRAFT'
       OR NEW."phase" IS DISTINCT FROM 'IDLE'
       OR NEW."configurationLockedAt" IS NOT NULL
       OR NEW."queueFinalizedAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid fully customised Fresh Squad draft'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW."mode" = 'CUSTOM'
     AND NEW."format" = 'CUSTOM_RETENTION'
  THEN
    IF NEW."leagueId" IS NOT NULL
       OR NEW."season" IS NOT NULL
       OR NEW."rulebookId" IS NOT NULL
       OR NEW."datasetId" IS NOT NULL
       OR NEW."leagueRulesId" IS NOT NULL
       OR NEW."hostUserId" IS NULL
       OR NEW."status"::text IS DISTINCT FROM 'DRAFT'
       OR NEW."phase"::text IS DISTINCT FROM 'IDLE'
       OR NEW."configurationLockedAt" IS NOT NULL
       OR NEW."queueFinalizedAt" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Invalid fully customised retention draft'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  SELECT * INTO d
  FROM public."AuctionDataset"
  WHERE "id" = NEW."datasetId"
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Selected dataset does not exist'
      USING ERRCODE = '23503';
  END IF;

  IF d."verifiedAt" IS NULL
     OR d."contentDigest" IS NULL
  THEN
    RAISE EXCEPTION
      'Selected dataset is not published'
      USING ERRCODE = '23514';
  END IF;

  IF NOT (
    CASE NEW."format"
      WHEN 'FRESH_SQUAD'
        THEN d."freshSquadReady"
      WHEN 'OFFICIAL_RETENTION'
        THEN d."officialRetentionReady"
      WHEN 'CUSTOM_RETENTION'
        THEN d."customRetentionReady"
      ELSE FALSE
    END
  ) THEN
    RAISE EXCEPTION
      'Dataset is not ready for selected auction format'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TABLE public."AuctionCustomFreshSquadDraft" (
  "auctionId" UUID PRIMARY KEY,
  "schemaVersion" INTEGER NOT NULL DEFAULT 1,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "payload" JSONB NOT NULL,
  "contentDigest" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AuctionCustomFreshSquadDraft_auctionId_fkey"
    FOREIGN KEY ("auctionId")
    REFERENCES public."Auction"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT,

  CONSTRAINT "custom_fresh_draft_revision_check"
    CHECK (
      "schemaVersion" = 1
      AND "revision" >= 1
      AND "contentDigest" ~ '^[0-9a-f]{64}$'
    ),

  CONSTRAINT "custom_fresh_draft_payload_check"
    CHECK ((
      jsonb_typeof("payload") = 'object'
      AND "payload"->>'auctionId' = "auctionId"::text
      AND "payload"->>'format' = 'FRESH_SQUAD'
      AND "payload"->>'mode' = 'CUSTOM'
      AND jsonb_typeof("payload"->'teams') = 'array'
      AND jsonb_typeof("payload"->'players') = 'array'
      AND NOT ("payload" ?| ARRAY[
        'previousPlayers', 'retainedPlayers',
        'maximumRetentionSlots', 'rtmEnabled'
      ])
    ) IS TRUE)
);

CREATE FUNCTION public.auction_protect_custom_fresh_draft()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  parent public."Auction"%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Custom Fresh Squad draft deletion is not enabled'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO parent
  FROM public."Auction"
  WHERE "id" = NEW."auctionId"
  FOR UPDATE;

  IF NOT FOUND
     OR parent."mode" IS DISTINCT FROM 'CUSTOM'
     OR parent."format" IS DISTINCT FROM 'FRESH_SQUAD'
     OR parent."status" IS DISTINCT FROM 'DRAFT'
     OR parent."phase" IS DISTINCT FROM 'IDLE'
     OR parent."hostUserId" IS NULL
     OR parent."configurationLockedAt" IS NOT NULL
     OR parent."queueFinalizedAt" IS NOT NULL
  THEN
    RAISE EXCEPTION 'Custom Fresh Squad draft parent unavailable'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."revision" IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'Invalid initial Fresh Squad draft revision'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
       OR NEW."schemaVersion" IS DISTINCT FROM OLD."schemaVersion"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR NEW."revision"::bigint <>
          OLD."revision"::bigint + 1
    THEN
      RAISE EXCEPTION 'Invalid Fresh Squad draft revision transition'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionCustomFreshSquadDraft_protect"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionCustomFreshSquadDraft"
FOR EACH ROW
EXECUTE FUNCTION public.auction_protect_custom_fresh_draft();

CREATE TRIGGER "AuctionCustomFreshSquadDraft_reject_truncate"
BEFORE TRUNCATE
ON public."AuctionCustomFreshSquadDraft"
FOR EACH STATEMENT
EXECUTE FUNCTION public.auction_reject_snapshot_truncate();

COMMIT;
