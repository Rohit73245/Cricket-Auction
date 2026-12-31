BEGIN;

CREATE FUNCTION public.auction_protect_queue_finalization()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
    player_count bigint;
    team_count bigint;
    minimum_position integer;
    maximum_position integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."queueFinalizedAt" IS NOT NULL THEN
            RAISE EXCEPTION
                'Auction cannot be created with a finalized queue'
                USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
    END IF;

    IF OLD."queueFinalizedAt" IS NOT NULL THEN
        IF NEW."queueFinalizedAt"
            IS DISTINCT FROM OLD."queueFinalizedAt"
        THEN
            RAISE EXCEPTION
                'Auction queue finalization is permanent'
                USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
    END IF;

    IF NEW."queueFinalizedAt" IS NULL THEN
        RETURN NEW;
    END IF;

    IF OLD."format" IS DISTINCT FROM 'FRESH_SQUAD'
       OR NEW."format" IS DISTINCT FROM 'FRESH_SQUAD'
       OR OLD."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
       OR NEW."mode" IS DISTINCT FROM 'EXISTING_LEAGUE'
       OR OLD."status" IS DISTINCT FROM 'DRAFT'
       OR NEW."status" IS DISTINCT FROM 'DRAFT'
       OR OLD."phase" IS DISTINCT FROM 'IDLE'
       OR NEW."phase" IS DISTINCT FROM 'IDLE'
       OR OLD."hostUserId" IS NULL
       OR NEW."hostUserId"
          IS DISTINCT FROM OLD."hostUserId"
       OR OLD."configurationLockedAt" IS NULL
       OR NEW."configurationLockedAt"
          IS DISTINCT FROM OLD."configurationLockedAt"
       OR OLD."queueMode" IS NULL
       OR NEW."queueMode"
          IS DISTINCT FROM OLD."queueMode"
    THEN
        RAISE EXCEPTION
            'Invalid Fresh Squad queue finalization transition'
            USING ERRCODE = '23514';
    END IF;

    SELECT count(*), min("queueOrder"), max("queueOrder")
    INTO player_count, minimum_position, maximum_position
    FROM public."AuctionPlayer"
    WHERE "auctionId" = OLD."id";

    SELECT count(*)
    INTO team_count
    FROM public."AuctionTeam"
    WHERE "auctionId" = OLD."id";

    IF player_count = 0
       OR minimum_position IS DISTINCT FROM 1
       OR maximum_position IS DISTINCT FROM player_count
       OR team_count < 2
    THEN
        RAISE EXCEPTION
            'Incomplete queue finalization inventory'
            USING ERRCODE = '23514';
    END IF;

    IF jsonb_typeof(OLD."selectedTeams")
           IS DISTINCT FROM 'array'
    THEN
        RAISE EXCEPTION
            'Invalid selected team inventory'
            USING ERRCODE = '23514';
    END IF;

    IF team_count <> jsonb_array_length(OLD."selectedTeams")
    THEN
        RAISE EXCEPTION
            'Incomplete participating team inventory'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public."AuctionPlayer"
        WHERE "auctionId" = OLD."id"
          AND (
              "status" IS DISTINCT FROM 'QUEUED'
              OR "teamId" IS NOT NULL
              OR "soldPrice" IS NOT NULL
              OR "biddingStartedAt" IS NOT NULL
              OR "biddingEndsAt" IS NOT NULL
              OR "completedAt" IS NOT NULL
          )
    ) OR EXISTS (
        SELECT 1
        FROM public."Bid"
        WHERE "auctionId" = OLD."id"
    ) OR EXISTS (
        SELECT 1
        FROM public."AuctionRetainedPlayer"
        WHERE "auctionId" = OLD."id"
    ) THEN
        RAISE EXCEPTION
            'Processed auction inventory cannot be finalized'
            USING ERRCODE = '23514';
    END IF;

    IF OLD."queueMode" = 'ALL_PLAYERS'
       AND EXISTS (
           SELECT 1
           FROM public."AuctionPlayer"
           WHERE "auctionId" = OLD."id"
             AND (
                 "setNumber" IS NOT NULL
                 OR "setCode" IS NOT NULL
                 OR "setAssignmentSource" IS NOT NULL
             )
       )
    THEN
        RAISE EXCEPTION
            'Unexpected All Players set metadata'
            USING ERRCODE = '23514';
    END IF;

    IF OLD."queueMode" = 'SET_WISE'
       AND EXISTS (
           SELECT 1
           FROM public."AuctionPlayer"
           WHERE "auctionId" = OLD."id"
             AND (
                 "setNumber" IS NULL
                 OR "setNumber" <= 0
                 OR "setCode" IS NULL
                 OR btrim("setCode") = ''
                 OR "setAssignmentSource" IS NULL
             )
       )
    THEN
        RAISE EXCEPTION
            'Incomplete Set-wise queue metadata'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER "Auction_protect_queue_finalization"
BEFORE INSERT OR UPDATE
ON public."Auction"
FOR EACH ROW
EXECUTE FUNCTION
    public.auction_protect_queue_finalization();


CREATE FUNCTION public.auction_protect_finalized_player_queue()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
    parent_row record;
    old_parent uuid;
    new_parent uuid;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        old_parent := OLD."auctionId";
    END IF;

    IF TG_OP <> 'DELETE' THEN
        new_parent := NEW."auctionId";
    END IF;

    -- Coordinate queue mutations with parent finalization.
    -- Lock both parents in stable order if a row is moved.
    FOR parent_row IN
        SELECT "id", "queueFinalizedAt"
        FROM public."Auction"
        WHERE "id" IN (old_parent, new_parent)
        ORDER BY "id"
        FOR UPDATE
    LOOP
        IF parent_row."queueFinalizedAt" IS NULL THEN
            CONTINUE;
        END IF;

        IF TG_OP = 'INSERT' OR TG_OP = 'DELETE' THEN
            RAISE EXCEPTION
                'Finalized player inventory is immutable'
                USING ERRCODE = '23514';
        END IF;

        IF NEW."id" IS DISTINCT FROM OLD."id"
           OR NEW."auctionId"
              IS DISTINCT FROM OLD."auctionId"
           OR NEW."playerId"
              IS DISTINCT FROM OLD."playerId"
           OR NEW."queueOrder"
              IS DISTINCT FROM OLD."queueOrder"
           OR NEW."basePrice"
              IS DISTINCT FROM OLD."basePrice"
           OR NEW."officialSerial"
              IS DISTINCT FROM OLD."officialSerial"
           OR NEW."setNumber"
              IS DISTINCT FROM OLD."setNumber"
           OR NEW."setCode"
              IS DISTINCT FROM OLD."setCode"
           OR NEW."setAssignmentSource"
              IS DISTINCT FROM OLD."setAssignmentSource"
        THEN
            RAISE EXCEPTION
                'Finalized player queue is immutable'
                USING ERRCODE = '23514';
        END IF;
    END LOOP;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER "AuctionPlayer_protect_finalized_queue"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionPlayer"
FOR EACH ROW
EXECUTE FUNCTION
    public.auction_protect_finalized_player_queue();

COMMIT;
