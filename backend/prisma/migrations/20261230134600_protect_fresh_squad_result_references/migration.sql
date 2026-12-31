BEGIN;

-- Protect references involving official Fresh Squad auctions.
-- Preserve legacy-only reference behaviour and existing activation gates.

CREATE FUNCTION public.protect_fresh_squad_result_references()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
    old_auction uuid;
    new_auction uuid;

    old_player uuid;
    new_player uuid;

    old_team uuid;
    new_team uuid;

    old_player_parent uuid;
    new_player_parent uuid;

    old_team_parent uuid;
    new_team_parent uuid;

    reference_row record;
    parent_row record;

    old_mismatch boolean := false;
    new_mismatch boolean := false;

    protected_scope boolean := false;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        old_auction := OLD."auctionId";
        old_team := OLD."teamId";

        IF TG_TABLE_NAME = 'Bid' THEN
            old_player := OLD."auctionPlayerId";
        END IF;
    END IF;

    IF TG_OP <> 'DELETE' THEN
        new_auction := NEW."auctionId";
        new_team := NEW."teamId";

        IF TG_TABLE_NAME = 'Bid' THEN
            new_player := NEW."auctionPlayerId";
        END IF;
    END IF;

    -- Player classification without a team association
    -- remains governed by the existing terminal protection.
    IF TG_TABLE_NAME = 'AuctionPlayer'
        AND old_team IS NULL
        AND new_team IS NULL
    THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;

        RETURN NEW;
    END IF;

    -- Stabilize referenced player identities.
    IF TG_TABLE_NAME = 'Bid' THEN
        FOR reference_row IN
            SELECT "id", "auctionId"
            FROM public."AuctionPlayer"
            WHERE "id" IN (old_player, new_player)
            ORDER BY "id"
            FOR SHARE
        LOOP
            IF reference_row."id" = old_player THEN
                old_player_parent := reference_row."auctionId";
            END IF;

            IF reference_row."id" = new_player THEN
                new_player_parent := reference_row."auctionId";
            END IF;
        END LOOP;
    END IF;

    -- Stabilize referenced team identities.
    FOR reference_row IN
        SELECT "id", "auctionId"
        FROM public."AuctionTeam"
        WHERE "id" IN (old_team, new_team)
        ORDER BY "id"
        FOR SHARE
    LOOP
        IF reference_row."id" = old_team THEN
            old_team_parent := reference_row."auctionId";
        END IF;

        IF reference_row."id" = new_team THEN
            new_team_parent := reference_row."auctionId";
        END IF;
    END LOOP;

    IF TG_TABLE_NAME = 'Bid' THEN
        IF TG_OP <> 'INSERT' THEN
            old_mismatch :=
                old_player_parent IS DISTINCT FROM old_auction
                OR old_team_parent IS DISTINCT FROM old_auction;
        END IF;

        IF TG_OP <> 'DELETE' THEN
            new_mismatch :=
                new_player_parent IS DISTINCT FROM new_auction
                OR new_team_parent IS DISTINCT FROM new_auction;
        END IF;

    ELSE
        IF TG_OP <> 'INSERT' AND old_team IS NOT NULL THEN
            old_mismatch :=
                old_team_parent IS DISTINCT FROM old_auction;
        END IF;

        IF TG_OP <> 'DELETE' AND new_team IS NOT NULL THEN
            new_mismatch :=
                new_team_parent IS DISTINCT FROM new_auction;
        END IF;
    END IF;

    IF old_mismatch OR new_mismatch THEN

        -- Coordinate scope checks with parent lifecycle changes.
        FOR parent_row IN
            SELECT "id", "format", "mode"
            FROM public."Auction"
            WHERE "id" IN (
                old_auction,
                new_auction,
                old_player_parent,
                new_player_parent,
                old_team_parent,
                new_team_parent
            )
            ORDER BY "id"
            FOR UPDATE
        LOOP
            IF parent_row."format"::text = 'FRESH_SQUAD'
                AND parent_row."mode"::text = 'EXISTING_LEAGUE'
            THEN
                protected_scope := true;
            END IF;
        END LOOP;

        IF protected_scope THEN
            RAISE EXCEPTION
                'Fresh Squad result references must belong to the same auction'
                USING ERRCODE = '23514';
        END IF;

    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER "Bid_protect_fresh_squad_references"
BEFORE INSERT OR UPDATE OR DELETE
ON public."Bid"
FOR EACH ROW
EXECUTE FUNCTION public.protect_fresh_squad_result_references();

CREATE TRIGGER "AuctionPlayer_protect_fresh_squad_team_reference"
BEFORE INSERT OR UPDATE OR DELETE
ON public."AuctionPlayer"
FOR EACH ROW
EXECUTE FUNCTION public.protect_fresh_squad_result_references();

-- A TRUNCATE bypasses row-level DELETE triggers.
-- Prevent bulk removal when official Fresh Squad records exist.

CREATE FUNCTION public.protect_fresh_squad_result_truncation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
    LOCK TABLE public."Auction" IN SHARE MODE;

    IF EXISTS (
        SELECT 1
        FROM public."Auction"
        WHERE "format"::text = 'FRESH_SQUAD'
          AND "mode"::text = 'EXISTING_LEAGUE'
    ) THEN
        RAISE EXCEPTION
            'Fresh Squad result tables cannot be truncated'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$function$;

CREATE TRIGGER "Bid_protect_fresh_squad_truncation"
BEFORE TRUNCATE
ON public."Bid"
FOR EACH STATEMENT
EXECUTE FUNCTION public.protect_fresh_squad_result_truncation();

CREATE TRIGGER "AuctionTeam_protect_fresh_squad_truncation"
BEFORE TRUNCATE
ON public."AuctionTeam"
FOR EACH STATEMENT
EXECUTE FUNCTION public.protect_fresh_squad_result_truncation();

-- Fail closed if pre-existing protected cross-auction references exist.
-- Do not silently modify existing records.

DO $validation$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public."Bid" b
        JOIN public."AuctionPlayer" p
            ON p."id" = b."auctionPlayerId"
        JOIN public."AuctionTeam" t
            ON t."id" = b."teamId"
        WHERE (
            b."auctionId" IS DISTINCT FROM p."auctionId"
            OR b."auctionId" IS DISTINCT FROM t."auctionId"
        )
        AND EXISTS (
            SELECT 1
            FROM public."Auction" a
            WHERE a."id" IN (
                b."auctionId", p."auctionId", t."auctionId"
            )
            AND a."format"::text = 'FRESH_SQUAD'
            AND a."mode"::text = 'EXISTING_LEAGUE'
        )
    ) OR EXISTS (
        SELECT 1
        FROM public."AuctionPlayer" p
        JOIN public."AuctionTeam" t
            ON t."id" = p."teamId"
        WHERE p."auctionId" IS DISTINCT FROM t."auctionId"
        AND EXISTS (
            SELECT 1
            FROM public."Auction" a
            WHERE a."id" IN (p."auctionId", t."auctionId")
              AND a."format"::text = 'FRESH_SQUAD'
              AND a."mode"::text = 'EXISTING_LEAGUE'
        )
    ) THEN
        RAISE EXCEPTION
            'Existing Fresh Squad cross-auction references require review'
            USING ERRCODE = '23514';
    END IF;
END;
$validation$;

COMMIT;
