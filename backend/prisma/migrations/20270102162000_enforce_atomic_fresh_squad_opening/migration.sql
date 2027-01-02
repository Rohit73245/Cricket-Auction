BEGIN;

-- 20270102162000_enforce_atomic_fresh_squad_opening
--
-- Deferred commit-time opening-state guard for controlled Fresh Squad
-- activation (1230.26A - Part A - Push 01/21).
--
-- Guarantees that NO DRAFT -> ACTIVE activation transaction for either
-- EXISTING_LEAGUE + FRESH_SQUAD or CUSTOM + FRESH_SQUAD can commit in an
-- incomplete ACTIVE/IDLE state or with mismatched player/set/timer state.
--
-- Approved timer constants (from fresh-squad-live-timer.policy.ts):
--   * FRESH_SQUAD_BIDDING_MS     = 15_000 (exact biddingEndsAt = biddingStartedAt + 15s)
--   * FRESH_SQUAD_PREPARATION_MS = 60_000 (no preparationStartedAt column exists;
--     DB enforces finite future preparationEndsAt bounded to <= 61s from commit,
--     while exact 60_000ms duration is enforced by transactional service tests).

CREATE FUNCTION public.auction_require_atomic_fresh_squad_opening()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
    a public."Auction"%ROWTYPE;
    total_count bigint;
    live_count bigint;
    queued_count bigint;
    first_set integer;
    min_set integer;
    now_utc timestamp(3);
BEGIN
    IF OLD."status"::text IS DISTINCT FROM 'DRAFT'
       OR NEW."status"::text IS DISTINCT FROM 'ACTIVE'
       OR NEW."format"::text IS DISTINCT FROM 'FRESH_SQUAD'
    THEN
        RETURN NULL;
    END IF;

    -- Re-read the final end-of-transaction parent state so no subsequent
    -- UPDATE within the same transaction can bypass opening validation.
    SELECT * INTO STRICT a
    FROM public."Auction"
    WHERE "id" = NEW."id";

    IF a."status"::text IS DISTINCT FROM 'ACTIVE'
       OR a."mode"::text NOT IN ('EXISTING_LEAGUE', 'CUSTOM')
       OR a."configurationLockedAt" IS NULL
       OR a."queueFinalizedAt" IS NULL
       OR a."queueFinalizedAt" < a."configurationLockedAt"
       OR a."emergencyPausedAt" IS NOT NULL
       OR a."emergencyPauseRemainingMs" IS NOT NULL
       OR a."emergencyPausePhase" IS NOT NULL
       OR a."emergencyPausePlayerId" IS NOT NULL
       OR a."finalReviewStartedAt" IS NOT NULL
       OR a."finalReviewEndsAt" IS NOT NULL
    THEN
        RAISE EXCEPTION 'Invalid committed Fresh Squad activation'
            USING ERRCODE = '23514';
    END IF;

    SELECT
        pg_catalog.count(*),
        pg_catalog.count(*) FILTER (WHERE "status"::text = 'LIVE'),
        pg_catalog.count(*) FILTER (WHERE "status"::text = 'QUEUED')
    INTO total_count, live_count, queued_count
    FROM public."AuctionPlayer"
    WHERE "auctionId" = a."id";

    IF total_count = 0 THEN
        RAISE EXCEPTION 'Fresh Squad activation requires finalized players'
            USING ERRCODE = '23514';
    END IF;

    IF a."queueMode"::text = 'ALL_PLAYERS' THEN
        IF a."phase"::text IS DISTINCT FROM 'BIDDING'
           OR live_count <> 1
           OR queued_count <> (total_count - 1)
           OR a."currentSetNumber" IS NOT NULL
           OR a."preparationEndsAt" IS NOT NULL
           OR NOT EXISTS (
               SELECT 1
               FROM public."AuctionPlayer" p
               WHERE p."auctionId" = a."id"
                 AND p."queueOrder" = 1
                 AND p."status"::text = 'LIVE'
                 AND p."teamId" IS NULL
                 AND p."soldPrice" IS NULL
                 AND p."completedAt" IS NULL
                 AND p."setNumber" IS NULL
                 AND p."setCode" IS NULL
                 AND p."setAssignmentSource" IS NULL
                 AND p."biddingStartedAt" IS NOT NULL
                 AND p."biddingEndsAt" IS NOT NULL
                 AND pg_catalog.isfinite(p."biddingStartedAt")
                 AND pg_catalog.isfinite(p."biddingEndsAt")
                 AND p."biddingEndsAt" = (p."biddingStartedAt" + interval '15 seconds')
           )
           OR EXISTS (
               SELECT 1
               FROM public."AuctionPlayer" p
               WHERE p."auctionId" = a."id"
                 AND p."queueOrder" > 1
                 AND (
                     p."status"::text IS DISTINCT FROM 'QUEUED'
                     OR p."teamId" IS NOT NULL
                     OR p."soldPrice" IS NOT NULL
                     OR p."biddingStartedAt" IS NOT NULL
                     OR p."biddingEndsAt" IS NOT NULL
                     OR p."completedAt" IS NOT NULL
                     OR p."setNumber" IS NOT NULL
                     OR p."setCode" IS NOT NULL
                     OR p."setAssignmentSource" IS NOT NULL
                 )
           )
        THEN
            RAISE EXCEPTION 'Invalid All Players opening state'
                USING ERRCODE = '23514';
        END IF;

    ELSIF a."queueMode"::text = 'SET_WISE' THEN
        SELECT "setNumber" INTO first_set
        FROM public."AuctionPlayer"
        WHERE "auctionId" = a."id"
          AND "queueOrder" = 1;

        SELECT pg_catalog.min("setNumber") INTO min_set
        FROM public."AuctionPlayer"
        WHERE "auctionId" = a."id";

        now_utc := (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3);

        IF a."phase"::text IS DISTINCT FROM 'SET_PREPARATION'
           OR live_count <> 0
           OR queued_count <> total_count
           OR first_set IS NULL
           OR first_set <= 0
           OR min_set IS DISTINCT FROM first_set
           OR a."currentSetNumber" IS DISTINCT FROM first_set
           OR a."preparationEndsAt" IS NULL
           OR NOT pg_catalog.isfinite(a."preparationEndsAt")
           OR a."preparationEndsAt" <= now_utc
           OR a."preparationEndsAt" > (now_utc + interval '61 seconds')
           OR EXISTS (
               SELECT 1
               FROM public."AuctionPlayer" p
               WHERE p."auctionId" = a."id"
                 AND (
                     p."status"::text IS DISTINCT FROM 'QUEUED'
                     OR p."teamId" IS NOT NULL
                     OR p."soldPrice" IS NOT NULL
                     OR p."biddingStartedAt" IS NOT NULL
                     OR p."biddingEndsAt" IS NOT NULL
                     OR p."completedAt" IS NOT NULL
                 )
           )
        THEN
            RAISE EXCEPTION 'Invalid Set-wise opening state'
                USING ERRCODE = '23514';
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid Fresh Squad queue mode'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$function$;

CREATE CONSTRAINT TRIGGER fresh_squad_require_atomic_opening
AFTER UPDATE ON public."Auction"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (
    OLD."status" IS DISTINCT FROM NEW."status"
    AND NEW."format" = 'FRESH_SQUAD'::public."AuctionFormat"
    AND NEW."status" = 'ACTIVE'::public."AuctionStatus"
)
EXECUTE FUNCTION public.auction_require_atomic_fresh_squad_opening();

COMMIT;
