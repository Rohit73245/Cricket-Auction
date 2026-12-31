BEGIN;

-- Protect the complete finalized official Fresh Squad record.
-- Legacy auctions and unsupported workflows are not changed.

CREATE FUNCTION public.protect_final_fresh_squad_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
    IF OLD."format"::text IS DISTINCT FROM 'FRESH_SQUAD'
        OR OLD."mode"::text IS DISTINCT FROM 'EXISTING_LEAGUE'
        OR OLD."finalReviewStartedAt" IS NULL
    THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;

        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Final-review auction cannot be deleted'
            USING ERRCODE = '23514';
    END IF;

    -- The only permitted parent mutation after review entry
    -- is the original ACTIVE / FINAL_REVIEW -> COMPLETED /
    -- FINISHED transition.

    IF OLD."status"::text IS DISTINCT FROM 'ACTIVE'
        OR OLD."phase"::text IS DISTINCT FROM 'FINAL_REVIEW'
        OR NEW."status"::text IS DISTINCT FROM 'COMPLETED'
        OR NEW."phase"::text IS DISTINCT FROM 'FINISHED'
    THEN
        RAISE EXCEPTION
            'Final-review auction state is immutable'
            USING ERRCODE = '23514';
    END IF;

    IF (
        to_jsonb(NEW)
        - ARRAY['status', 'phase', 'updatedAt']::text[]
    ) IS DISTINCT FROM (
        to_jsonb(OLD)
        - ARRAY['status', 'phase', 'updatedAt']::text[]
    )
    THEN
        RAISE EXCEPTION
            'Final-review closure changed protected metadata'
            USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public."AuctionPlayer"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1
        FROM public."AuctionPlayer"
        WHERE "auctionId" = OLD."id"
          AND "status"::text NOT IN (
            'SOLD',
            'UNSOLD',
            'NOT_AUCTIONED'
          )
    ) THEN
        RAISE EXCEPTION
            'Auction contains unresolved players'
            USING ERRCODE = '23514';
    END IF;

    IF (
        SELECT count(*)
        FROM public."AuctionTeam"
        WHERE "auctionId" = OLD."id"
    ) < 2 OR EXISTS (
        SELECT 1
        FROM public."AuctionTeam"
        WHERE "auctionId" = OLD."id"
          AND (
            "squadCompletedAt" IS NULL
            OR "squadCompletionSource" IS NULL
          )
    ) THEN
        RAISE EXCEPTION
            'Auction contains incomplete squads'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER "Auction_protect_terminal_results"
BEFORE UPDATE OR DELETE
ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION public.protect_final_fresh_squad_parent();


-- All result-bearing child records coordinate with the
-- same parent lock used by the application transactions.

CREATE FUNCTION public.protect_final_fresh_squad_children()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
    old_parent uuid;
    new_parent uuid;
    parent_row record;
    requests_not_auctioned boolean := false;
    classification_allowed boolean := false;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        old_parent := OLD."auctionId";
    END IF;

    IF TG_OP <> 'DELETE' THEN
        new_parent := NEW."auctionId";
    END IF;

    IF TG_TABLE_NAME = 'AuctionPlayer' THEN
        IF TG_OP <> 'INSERT' THEN
            IF OLD."status"::text = 'NOT_AUCTIONED' THEN
                RAISE EXCEPTION
                    'Not Auctioned player is immutable'
                    USING ERRCODE = '23514';
            END IF;
        END IF;

        IF TG_OP <> 'DELETE' THEN
            requests_not_auctioned :=
                NEW."status"::text = 'NOT_AUCTIONED';
        END IF;
    END IF;

    -- Lock only finalized official Fresh Squad parents.
    -- Stable ordering also protects attempted row transfers.

    FOR parent_row IN
        SELECT
            "id",
            "status",
            "phase",
            "finalReviewStartedAt",
            "finalReviewEndsAt"
        FROM public."Auction"
        WHERE "id" IN (old_parent, new_parent)
          AND "format"::text = 'FRESH_SQUAD'
          AND "mode"::text = 'EXISTING_LEAGUE'
          AND "queueFinalizedAt" IS NOT NULL
        ORDER BY "id"
        FOR UPDATE
    LOOP
        IF parent_row."finalReviewStartedAt" IS NULL THEN
            CONTINUE;
        END IF;

        -- The only child mutation allowed during review is
        -- classification of a genuinely unpresented player.

        IF TG_TABLE_NAME = 'AuctionPlayer'
            AND TG_OP = 'UPDATE'
            AND requests_not_auctioned
        THEN
            IF old_parent = new_parent
                AND old_parent = parent_row."id"
                AND parent_row."status"::text = 'ACTIVE'
                AND parent_row."phase"::text = 'FINAL_REVIEW'
                AND parent_row."finalReviewEndsAt" IS NOT NULL
                AND OLD."status"::text = 'QUEUED'
                AND OLD."teamId" IS NULL
                AND OLD."soldPrice" IS NULL
                AND OLD."biddingStartedAt" IS NULL
                AND OLD."biddingEndsAt" IS NULL
                AND OLD."completedAt" IS NULL
                AND (
                    to_jsonb(NEW)
                    - ARRAY['status', 'updatedAt']::text[]
                ) IS NOT DISTINCT FROM (
                    to_jsonb(OLD)
                    - ARRAY['status', 'updatedAt']::text[]
                )
                AND NOT EXISTS (
                    SELECT 1
                    FROM public."Bid"
                    WHERE "auctionPlayerId" = OLD."id"
                )
            THEN
                classification_allowed := true;
                CONTINUE;
            END IF;
        END IF;

        RAISE EXCEPTION
            'Final-review auction results are immutable'
            USING ERRCODE = '23514';
    END LOOP;

    IF requests_not_auctioned
        AND NOT classification_allowed
    THEN
        RAISE EXCEPTION
            'Not Auctioned requires a final-review closure'
            USING ERRCODE = '23514';
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionPlayer_protect_terminal_results"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionPlayer"
FOR EACH ROW
EXECUTE FUNCTION public.protect_final_fresh_squad_children();

CREATE TRIGGER "AuctionTeam_protect_terminal_results"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionTeam"
FOR EACH ROW
EXECUTE FUNCTION public.protect_final_fresh_squad_children();

CREATE TRIGGER "Bid_protect_terminal_results"
BEFORE INSERT OR UPDATE OR DELETE
ON public."Bid"
FOR EACH ROW
EXECUTE FUNCTION public.protect_final_fresh_squad_children();

CREATE TRIGGER "AuctionPlayerAllocation_protect_terminal_results"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionPlayerAllocation"
FOR EACH ROW
EXECUTE FUNCTION public.protect_final_fresh_squad_children();

CREATE TRIGGER "AuctionRetainedPlayer_protect_terminal_results"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionRetainedPlayer"
FOR EACH ROW
EXECUTE FUNCTION public.protect_final_fresh_squad_children();


-- The classification writer intentionally updates players
-- before updating their parent auction.
--
-- This deferred constraint checks the final transaction
-- state. Classifications cannot commit independently while
-- the auction remains active.

CREATE FUNCTION public.verify_not_auctioned_terminal_commit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public."Auction"
        WHERE "id" = NEW."auctionId"
          AND "format"::text = 'FRESH_SQUAD'
          AND "mode"::text = 'EXISTING_LEAGUE'
          AND "status"::text = 'COMPLETED'
          AND "phase"::text = 'FINISHED'
          AND "queueFinalizedAt" IS NOT NULL
          AND "finalReviewStartedAt" IS NOT NULL
          AND "finalReviewEndsAt" IS NOT NULL
    ) THEN
        RAISE EXCEPTION
            'Not Auctioned requires atomic auction completion'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE CONSTRAINT TRIGGER "AuctionPlayer_verify_terminal_commit"
AFTER UPDATE
ON public."AuctionPlayer"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW."status"::text = 'NOT_AUCTIONED')
EXECUTE FUNCTION public.verify_not_auctioned_terminal_commit();

COMMIT;
