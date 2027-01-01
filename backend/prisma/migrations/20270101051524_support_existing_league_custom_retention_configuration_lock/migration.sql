-- Existing League Custom Retention configuration protection.
-- Other activation and finalization boundaries remain unchanged.

ALTER TABLE public."Auction"
    DROP CONSTRAINT "auction_configuration_lock_check",
    ADD CONSTRAINT "auction_configuration_lock_check"
    CHECK (
        "configurationLockedAt" IS NULL
        OR (
            (
                "format" IS NOT DISTINCT FROM 'FRESH_SQUAD'
                OR "format" IS NOT DISTINCT FROM 'OFFICIAL_RETENTION'
                OR "format" IS NOT DISTINCT FROM 'CUSTOM_RETENTION'
            )
            AND "mode" = 'EXISTING_LEAGUE'
            AND "hostUserId" IS NOT NULL
            AND "queueMode" IS NOT NULL
            AND "excludedPlayerIds" IS NOT NULL
            AND "selectedTeams" IS NOT NULL
            AND jsonb_typeof("selectedTeams") = 'array'
        )
    );

CREATE OR REPLACE FUNCTION public.auction_protect_fresh_squad_configuration()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
    configuration_changed boolean;
BEGIN
    -- A permanent lock must never be cleared or replaced.
    IF OLD."configurationLockedAt" IS NOT NULL THEN
        IF NEW."configurationLockedAt"
                IS DISTINCT FROM OLD."configurationLockedAt"
            OR NEW."selectedTeams"
                IS DISTINCT FROM OLD."selectedTeams"
            OR NEW."excludedPlayerIds"
                IS DISTINCT FROM OLD."excludedPlayerIds"
            OR NEW."queueMode"
                IS DISTINCT FROM OLD."queueMode"
        THEN
            RAISE EXCEPTION
                'Fresh Squad configuration is permanently locked'
                USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
    END IF;

    IF (
        OLD."format" IS DISTINCT FROM 'FRESH_SQUAD'
        AND OLD."format" IS DISTINCT FROM 'OFFICIAL_RETENTION'
        AND (OLD."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
             OR OLD."mode" IS DISTINCT FROM 'EXISTING_LEAGUE')
    ) AND (
        NEW."format" IS DISTINCT FROM 'FRESH_SQUAD'
        AND NEW."format" IS DISTINCT FROM 'OFFICIAL_RETENTION'
        AND (NEW."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
             OR NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE')
    )
    THEN
        RETURN NEW;
    END IF;

    configuration_changed :=
        NEW."selectedTeams"
            IS DISTINCT FROM OLD."selectedTeams"
        OR NEW."excludedPlayerIds"
            IS DISTINCT FROM OLD."excludedPlayerIds"
        OR NEW."queueMode"
            IS DISTINCT FROM OLD."queueMode";

    IF NOT configuration_changed
       AND NEW."configurationLockedAt" IS NULL
    THEN
        RETURN NEW;
    END IF;

    IF (
        OLD."format" IS DISTINCT FROM 'FRESH_SQUAD'
        AND OLD."format" IS DISTINCT FROM 'OFFICIAL_RETENTION'
        AND OLD."format" IS DISTINCT FROM 'CUSTOM_RETENTION'
    )
        OR NEW."format" IS DISTINCT FROM OLD."format"
       OR OLD."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
       OR NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
       OR OLD."status" IS DISTINCT FROM 'DRAFT'
       OR NEW."status" IS DISTINCT FROM 'DRAFT'
       OR OLD."phase" IS DISTINCT FROM 'IDLE'
       OR NEW."phase" IS DISTINCT FROM 'IDLE'
       OR OLD."hostUserId" IS NULL
       OR NEW."hostUserId"
            IS DISTINCT FROM OLD."hostUserId"
    THEN
        RAISE EXCEPTION
            'Invalid Fresh Squad configuration transition'
            USING ERRCODE = '23514';
    END IF;

    -- Lock acquisition must preserve the already
    -- validated configuration.
    IF NEW."configurationLockedAt" IS NOT NULL
       AND configuration_changed
    THEN
        RAISE EXCEPTION
            'Configuration cannot change during locking'
            USING ERRCODE = '23514';
    END IF;

    -- Reject configuration mutation or late locking
    -- after any initialization records exist.
    IF EXISTS (
        SELECT 1 FROM public."AuctionTeam"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1 FROM public."AuctionPlayer"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1 FROM public."Bid"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1 FROM public."AuctionRetainedPlayer"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1 FROM public."AuctionPlayerAllocation"
        WHERE "auctionId" = OLD."id"
    ) THEN
        RAISE EXCEPTION
            'Fresh Squad initialization inventory already exists'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;
