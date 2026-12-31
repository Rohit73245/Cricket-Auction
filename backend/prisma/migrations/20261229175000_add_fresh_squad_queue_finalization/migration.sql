BEGIN;

ALTER TABLE public."Auction"
ADD COLUMN "queueFinalizedAt" TIMESTAMP(3);

ALTER TABLE public."Auction"
ADD CONSTRAINT "auction_queue_finalization_check"
CHECK (
    "queueFinalizedAt" IS NULL
    OR (
        "format" IS NOT DISTINCT FROM 'FRESH_SQUAD'
        AND "mode" IS NOT DISTINCT FROM 'EXISTING_LEAGUE'
        AND "hostUserId" IS NOT NULL
        AND "configurationLockedAt" IS NOT NULL
        AND "queueMode" IS NOT NULL
        AND "queueFinalizedAt" >= "configurationLockedAt"
    )
);

COMMIT;
