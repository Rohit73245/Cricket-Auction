CREATE TYPE "SquadCompletionSource" AS ENUM (
    'DECLARE',
    'AUTO_MAXIMUM'
);

ALTER TABLE "AuctionTeam"
    ADD COLUMN "squadCompletedAt" TIMESTAMP(3),
    ADD COLUMN "squadCompletionSource" "SquadCompletionSource";

ALTER TABLE "AuctionTeam"
ADD CONSTRAINT "AuctionTeam_squad_completion_state_check"
CHECK (
    (
        "squadCompletedAt" IS NULL
        AND "squadCompletionSource" IS NULL
    )
    OR
    (
        "squadCompletedAt" IS NOT NULL
        AND "squadCompletionSource" IS NOT NULL
    )
);

CREATE FUNCTION public.protect_auction_team_squad_completion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
    IF OLD."squadCompletedAt" IS NOT NULL
       AND (
           NEW."squadCompletedAt"
               IS DISTINCT FROM OLD."squadCompletedAt"
           OR NEW."squadCompletionSource"
               IS DISTINCT FROM OLD."squadCompletionSource"
       )
    THEN
        RAISE EXCEPTION
            'Recorded squad completion cannot be modified or cleared.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "AuctionTeam_protect_squad_completion"
BEFORE UPDATE ON "AuctionTeam"
FOR EACH ROW
EXECUTE FUNCTION public.protect_auction_team_squad_completion();
