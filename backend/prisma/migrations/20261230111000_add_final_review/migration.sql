-- Add the shared final-review lifecycle phase.
ALTER TYPE public."AuctionPhase"
ADD VALUE 'FINAL_REVIEW';

-- Existing auctions retain NULL review timestamps.
ALTER TABLE public."Auction"
ADD COLUMN "finalReviewStartedAt" TIMESTAMP(3),
ADD COLUMN "finalReviewEndsAt" TIMESTAMP(3);

-- Compare the new enum value through text so the
-- migration does not depend on immediate enum usability
-- within the same PostgreSQL transaction.
ALTER TABLE public."Auction"
ADD CONSTRAINT "Auction_final_review_consistency"
CHECK (
    (
        "finalReviewStartedAt" IS NULL
        AND "finalReviewEndsAt" IS NULL
        AND "phase"::text <> 'FINAL_REVIEW'
    )
    OR
    (
        "finalReviewStartedAt" IS NOT NULL
        AND "finalReviewEndsAt" IS NOT NULL
        AND "finalReviewEndsAt" =
            "finalReviewStartedAt" + INTERVAL '60 seconds'
        AND "format" IS NOT NULL
        AND "preparationEndsAt" IS NULL
        AND "emergencyPausedAt" IS NULL
        AND "emergencyPauseRemainingMs" IS NULL
        AND "emergencyPausePhase" IS NULL
        AND "emergencyPausePlayerId" IS NULL
        AND (
            (
                "phase"::text = 'FINAL_REVIEW'
                AND "status"::text = 'ACTIVE'
            )
            OR
            (
                "phase"::text = 'FINISHED'
                AND "status"::text = 'COMPLETED'
            )
        )
    )
);

-- Once review begins, its timestamps cannot be
-- cleared, replaced, reset or extended.
CREATE FUNCTION public.protect_auction_final_review()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    IF OLD."finalReviewStartedAt" IS NOT NULL THEN
        IF NEW."finalReviewStartedAt"
                IS DISTINCT FROM OLD."finalReviewStartedAt"
            OR NEW."finalReviewEndsAt"
                IS DISTINCT FROM OLD."finalReviewEndsAt"
        THEN
            RAISE EXCEPTION
                'Final review timestamps are immutable'
                USING ERRCODE = '23514';
        END IF;

        IF OLD."phase"::text = 'FINISHED'
            AND (
                NEW."phase" IS DISTINCT FROM OLD."phase"
                OR NEW."status" IS DISTINCT FROM OLD."status"
            )
        THEN
            RAISE EXCEPTION
                'Completed final-review auction cannot reopen'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "Auction_protect_final_review"
BEFORE UPDATE ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION public.protect_auction_final_review();
