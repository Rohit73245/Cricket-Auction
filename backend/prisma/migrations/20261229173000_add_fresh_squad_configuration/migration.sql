BEGIN;

CREATE TYPE "AuctionQueueMode" AS ENUM (
    'ALL_PLAYERS',
    'SET_WISE'
);

ALTER TABLE "Auction"
    ADD COLUMN "queueMode" "AuctionQueueMode",
    ADD COLUMN "excludedPlayerIds" JSONB,
    ADD COLUMN "configurationLockedAt" TIMESTAMP(3);

ALTER TABLE "Auction"
    ADD CONSTRAINT "auction_exclusions_array_check"
    CHECK (
        "excludedPlayerIds" IS NULL
        OR jsonb_typeof("excludedPlayerIds") = 'array'
    ),
    ADD CONSTRAINT "auction_configuration_lock_check"
    CHECK (
        "configurationLockedAt" IS NULL
        OR (
            "format" IS NOT DISTINCT FROM 'FRESH_SQUAD'
            AND "mode" = 'EXISTING_LEAGUE'
            AND "hostUserId" IS NOT NULL
            AND "queueMode" IS NOT NULL
            AND "excludedPlayerIds" IS NOT NULL
            AND "selectedTeams" IS NOT NULL
            AND jsonb_typeof("selectedTeams") = 'array'
        )
    );

COMMIT;
