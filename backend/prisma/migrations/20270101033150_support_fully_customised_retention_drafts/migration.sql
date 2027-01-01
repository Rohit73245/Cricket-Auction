
-- Existing League snapshot verification remains mandatory.
-- Fully customised retention is supported only as an unlocked draft.

ALTER TABLE public."Auction"
DROP CONSTRAINT "Auction_format_references_check";

ALTER TABLE public."Auction"
ADD CONSTRAINT "Auction_format_references_check"
CHECK (
    ((((format IS NULL) AND ("rulebookId" IS NULL) AND ("datasetId" IS NULL)) OR ((format IS NOT NULL) AND (mode = 'EXISTING_LEAGUE'::"AuctionMode") AND ("leagueId" IS NOT NULL) AND (season IS NOT NULL) AND ("rulebookId" IS NOT NULL) AND ("datasetId" IS NOT NULL))))
    OR (
        "format" = 'CUSTOM_RETENTION'
        AND "mode" = 'CUSTOM'
        AND "leagueId" IS NULL
        AND "season" IS NULL
        AND "rulebookId" IS NULL
        AND "datasetId" IS NULL
        AND "leagueRulesId" IS NULL
        AND "hostUserId" IS NOT NULL
        AND "status" = 'DRAFT'
        AND "phase" = 'IDLE'
        AND "configurationLockedAt" IS NULL
        AND "queueFinalizedAt" IS NULL
    ) IS TRUE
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

CREATE TABLE public."AuctionCustomRetentionDraft" (
    "auctionId" UUID NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "payload" JSONB NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuctionCustomRetentionDraft_pkey"
        PRIMARY KEY ("auctionId"),

    CONSTRAINT "AuctionCustomRetentionDraft_auctionId_fkey"
        FOREIGN KEY ("auctionId")
        REFERENCES public."Auction"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,

    CONSTRAINT "AuctionCustomRetentionDraft_payload_check"
        CHECK (
            "schemaVersion" = 1
            AND "revision" >= 1
            AND jsonb_typeof("payload") = 'object'
            AND "contentDigest" ~ '^[0-9a-f]{64}$'
        )
);

CREATE FUNCTION public.auction_guard_custom_retention_draft()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
    parent public."Auction"%ROWTYPE;
BEGIN
    SELECT * INTO parent
    FROM public."Auction"
    WHERE "id" = NEW."auctionId"
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Draft auction does not exist'
          USING ERRCODE = '23503';
    END IF;

    IF parent."mode" IS DISTINCT FROM 'CUSTOM'
       OR parent."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
       OR parent."status"::text IS DISTINCT FROM 'DRAFT'
       OR parent."phase"::text IS DISTINCT FROM 'IDLE'
       OR parent."hostUserId" IS NULL
       OR parent."configurationLockedAt" IS NOT NULL
       OR parent."queueFinalizedAt" IS NOT NULL
    THEN
        RAISE EXCEPTION 'Custom retention draft is not writable'
          USING ERRCODE = '23514';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW."revision" <> 1 THEN
            RAISE EXCEPTION 'Initial draft revision must be one'
              USING ERRCODE = '23514';
        END IF;
    ELSE
        IF NEW."auctionId" IS DISTINCT FROM OLD."auctionId"
           OR NEW."schemaVersion" IS DISTINCT FROM OLD."schemaVersion"
           OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
           OR NEW."revision" <> OLD."revision" + 1
        THEN
            RAISE EXCEPTION 'Invalid draft revision or identity change'
              USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionCustomRetentionDraft_guard"
BEFORE INSERT OR UPDATE
ON public."AuctionCustomRetentionDraft"
FOR EACH ROW
EXECUTE FUNCTION public.auction_guard_custom_retention_draft();
