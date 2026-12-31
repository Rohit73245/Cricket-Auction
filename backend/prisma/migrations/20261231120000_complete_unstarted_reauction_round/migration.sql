BEGIN;

-- Existing staged write fences remain unchanged.

ALTER TABLE public."ReauctionRound"
DROP CONSTRAINT "ReauctionRound_timestamp_state";

ALTER TABLE public."ReauctionRound"
ADD CONSTRAINT "ReauctionRound_timestamp_state"
CHECK (
  (
  (
    "status" = 'DRAFT'
    AND "finalizedAt" IS NULL
    AND "startedAt" IS NULL
    AND "completedAt" IS NULL
  )
  OR
  (
    "status" = 'FINALIZED'
    AND "finalizedAt" IS NOT NULL
    AND "startedAt" IS NULL
    AND "completedAt" IS NULL
  )
  OR
  (
    "status" = 'ACTIVE'
    AND "finalizedAt" IS NOT NULL
    AND "startedAt" IS NOT NULL
    AND "startedAt" >= "finalizedAt"
    AND "completedAt" IS NULL
  )
  OR
  (
    "status" = 'COMPLETED'
    AND "finalizedAt" IS NOT NULL
    AND "startedAt" IS NOT NULL
    AND "completedAt" IS NOT NULL
    AND "startedAt" >= "finalizedAt"
    AND "completedAt" >= "startedAt"
  )
  OR
  (
    "status" = 'CANCELLED'
    AND "finalizedAt" IS NULL
    AND "startedAt" IS NULL
    AND "completedAt" IS NOT NULL
    AND "completedAt" >= "createdAt"
  )
)
  OR
  (
    "status" = 'COMPLETED'
    AND "finalizedAt" IS NOT NULL
    AND "startedAt" IS NULL
    AND "completedAt" IS NOT NULL
    AND "finalizedAt" >= "createdAt"
    AND "completedAt" >= "finalizedAt"
  )
);

CREATE FUNCTION public.verify_unstarted_reauction_completion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NEW."status" <> 'COMPLETED'
     OR NEW."startedAt" IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."ReauctionAttempt" p
    WHERE p."roundId" = NEW."id"
      AND p."auctionId" = NEW."auctionId"
  ) THEN
    RAISE EXCEPTION 'Unstarted completed round requires attempts';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."ReauctionAttempt" p
    WHERE p."roundId" = NEW."id"
      AND (
        p."auctionId" <> NEW."auctionId"
        OR p."status" <> 'NOT_AUCTIONED'
        OR p."biddingStartedAt" IS NOT NULL
        OR p."biddingEndsAt" IS NOT NULL
        OR p."completedAt" IS NOT NULL
        OR p."teamId" IS NOT NULL
        OR p."soldPrice" IS NOT NULL
      )
  ) THEN
    RAISE EXCEPTION 'Unstarted round contains presented attempts';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."Bid" b
    JOIN public."ReauctionAttempt" p
      ON p."id" = b."reauctionAttemptId"
    WHERE p."roundId" = NEW."id"
  ) THEN
    RAISE EXCEPTION 'Unstarted round contains bids';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."ReauctionRound" r
    WHERE r."auctionId" = NEW."auctionId"
      AND r."roundNumber" > NEW."roundNumber"
  ) THEN
    RAISE EXCEPTION 'Round exists after terminal omission';
  END IF;

  IF (
    SELECT count(*)
    FROM public."AuctionTeam" t
    WHERE t."auctionId" = NEW."auctionId"
  ) < 2 OR EXISTS (
    SELECT 1
    FROM public."AuctionTeam" t
    WHERE t."auctionId" = NEW."auctionId"
      AND (
        t."squadCompletedAt" IS NULL
        OR t."squadCompletedAt" > NEW."completedAt"
        OR t."squadCompletionSource" IS NULL
        OR t."squadCompletionSource"
          NOT IN ('DECLARE', 'AUTO_MAXIMUM')
      )
  ) THEN
    RAISE EXCEPTION 'Unstarted round requires completed squads';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."Auction" a
    WHERE a."id" = NEW."auctionId"
      AND a."format" = 'FRESH_SQUAD'
      AND a."mode" = 'EXISTING_LEAGUE'
      AND (
        (a."status" = 'ACTIVE' AND a."phase" = 'FINAL_REVIEW')
        OR a."status" = 'COMPLETED'
      )
  ) THEN
    RAISE EXCEPTION 'Unstarted round requires final review';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE CONSTRAINT TRIGGER "ReauctionRound_unstarted_completion"
AFTER INSERT OR UPDATE ON public."ReauctionRound"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION public.verify_unstarted_reauction_completion();

COMMIT;
