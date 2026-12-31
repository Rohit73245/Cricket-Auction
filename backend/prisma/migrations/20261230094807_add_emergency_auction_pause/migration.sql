-- Additive emergency pause persistence.
-- Existing auctions retain NULL pause metadata.

ALTER TABLE "Auction"
    ADD COLUMN "emergencyPausedAt" TIMESTAMP(3),
    ADD COLUMN "emergencyPauseRemainingMs" INTEGER,
    ADD COLUMN "emergencyPausePhase" "AuctionPhase",
    ADD COLUMN "emergencyPausePlayerId" TEXT;

-- Emergency pause metadata must be complete and coherent.
-- Legacy pause records without emergency metadata remain valid.

ALTER TABLE "Auction"
ADD CONSTRAINT "Auction_emergency_pause_state_check"
CHECK (
    (
        "emergencyPausedAt" IS NULL
        AND "emergencyPauseRemainingMs" IS NULL
        AND "emergencyPausePhase" IS NULL
        AND "emergencyPausePlayerId" IS NULL
    )
    OR
    (
        "emergencyPausedAt" IS NOT NULL
        AND "emergencyPauseRemainingMs" IS NOT NULL
        AND "emergencyPauseRemainingMs" > 0
        AND "emergencyPausePhase" IS NOT NULL
        AND "status" = 'PAUSED'
        AND "phase" = "emergencyPausePhase"
        AND (
            (
                "emergencyPausePhase" = 'BIDDING'
                AND "emergencyPauseRemainingMs" <= 30000
                AND "emergencyPausePlayerId" IS NOT NULL
                AND LENGTH("emergencyPausePlayerId") > 0
            )
            OR
            (
                "emergencyPausePhase" = 'SET_PREPARATION'
                AND "emergencyPauseRemainingMs" <= 60000
                AND "emergencyPausePlayerId" IS NULL
            )
        )
    )
);
