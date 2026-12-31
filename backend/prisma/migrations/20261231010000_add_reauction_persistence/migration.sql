BEGIN;

-- CreateEnum
CREATE TYPE "ReauctionRoundStatus" AS ENUM ('DRAFT', 'FINALIZED', 'ACTIVE', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReauctionAttemptStatus" AS ENUM ('QUEUED', 'LIVE', 'SOLD', 'UNSOLD', 'NOT_AUCTIONED');

-- AlterTable
ALTER TABLE "Bid" ADD COLUMN     "reauctionAttemptId" UUID;

-- CreateTable
CREATE TABLE "ReauctionRound" (
    "id" UUID NOT NULL,
    "auctionId" UUID NOT NULL,
    "roundNumber" INTEGER NOT NULL,
    "status" "ReauctionRoundStatus" NOT NULL DEFAULT 'DRAFT',
    "finalizedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReauctionRound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReauctionAttempt" (
    "id" UUID NOT NULL,
    "auctionId" UUID NOT NULL,
    "roundId" UUID NOT NULL,
    "auctionPlayerId" UUID NOT NULL,
    "queueOrder" INTEGER NOT NULL,
    "status" "ReauctionAttemptStatus" NOT NULL DEFAULT 'QUEUED',
    "basePrice" DECIMAL(12,2) NOT NULL,
    "soldPrice" DECIMAL(12,2),
    "teamId" UUID,
    "biddingStartedAt" TIMESTAMP(3),
    "biddingEndsAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReauctionAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReauctionRequest" (
    "id" UUID NOT NULL,
    "auctionId" UUID NOT NULL,
    "roundId" UUID NOT NULL,
    "auctionPlayerId" UUID NOT NULL,
    "teamId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "ReauctionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReauctionRound_auctionId_status_idx" ON "ReauctionRound"("auctionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReauctionRound_auctionId_id_key" ON "ReauctionRound"("auctionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReauctionRound_auctionId_roundNumber_key" ON "ReauctionRound"("auctionId", "roundNumber");

-- CreateIndex
CREATE INDEX "ReauctionAttempt_auctionId_status_idx" ON "ReauctionAttempt"("auctionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReauctionAttempt_auctionId_auctionPlayerId_id_key" ON "ReauctionAttempt"("auctionId", "auctionPlayerId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReauctionAttempt_roundId_auctionPlayerId_key" ON "ReauctionAttempt"("roundId", "auctionPlayerId");

-- CreateIndex
CREATE UNIQUE INDEX "ReauctionAttempt_roundId_queueOrder_key" ON "ReauctionAttempt"("roundId", "queueOrder");

-- CreateIndex
CREATE INDEX "ReauctionRequest_auctionId_roundId_withdrawnAt_idx" ON "ReauctionRequest"("auctionId", "roundId", "withdrawnAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReauctionRequest_roundId_teamId_auctionPlayerId_key" ON "ReauctionRequest"("roundId", "teamId", "auctionPlayerId");

-- CreateIndex
CREATE UNIQUE INDEX "AuctionPlayer_auctionId_id_key" ON "AuctionPlayer"("auctionId", "id");

-- CreateIndex
CREATE INDEX "Bid_reauctionAttemptId_createdAt_idx" ON "Bid"("reauctionAttemptId", "createdAt");

-- AddForeignKey
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_auctionId_auctionPlayerId_reauctionAttemptId_fkey" FOREIGN KEY ("auctionId", "auctionPlayerId", "reauctionAttemptId") REFERENCES "ReauctionAttempt"("auctionId", "auctionPlayerId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ReauctionRound" ADD CONSTRAINT "ReauctionRound_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ReauctionAttempt" ADD CONSTRAINT "ReauctionAttempt_auctionId_roundId_fkey" FOREIGN KEY ("auctionId", "roundId") REFERENCES "ReauctionRound"("auctionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ReauctionAttempt" ADD CONSTRAINT "ReauctionAttempt_auctionId_auctionPlayerId_fkey" FOREIGN KEY ("auctionId", "auctionPlayerId") REFERENCES "AuctionPlayer"("auctionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ReauctionAttempt" ADD CONSTRAINT "ReauctionAttempt_auctionId_teamId_fkey" FOREIGN KEY ("auctionId", "teamId") REFERENCES "AuctionTeam"("auctionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ReauctionRequest" ADD CONSTRAINT "ReauctionRequest_auctionId_roundId_fkey" FOREIGN KEY ("auctionId", "roundId") REFERENCES "ReauctionRound"("auctionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ReauctionRequest" ADD CONSTRAINT "ReauctionRequest_auctionId_auctionPlayerId_fkey" FOREIGN KEY ("auctionId", "auctionPlayerId") REFERENCES "AuctionPlayer"("auctionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ReauctionRequest" ADD CONSTRAINT "ReauctionRequest_auctionId_teamId_fkey" FOREIGN KEY ("auctionId", "teamId") REFERENCES "AuctionTeam"("auctionId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Positive round and queue positions.

ALTER TABLE "ReauctionRound"
ADD CONSTRAINT "ReauctionRound_positive_number"
CHECK ("roundNumber" > 0);

ALTER TABLE "ReauctionAttempt"
ADD CONSTRAINT "ReauctionAttempt_positive_values"
CHECK ("queueOrder" > 0 AND "basePrice" > 0);

-- One unfinished round per auction.

CREATE UNIQUE INDEX "ReauctionRound_one_open_round"
ON "ReauctionRound" ("auctionId")
WHERE "status" IN ('DRAFT', 'FINALIZED', 'ACTIVE');

-- One live reauction attempt per auction.

CREATE UNIQUE INDEX "ReauctionAttempt_one_live"
ON "ReauctionAttempt" ("auctionId")
WHERE "status" = 'LIVE';

-- One reauction sale per original player.

CREATE UNIQUE INDEX "ReauctionAttempt_one_sale"
ON "ReauctionAttempt" ("auctionId", "auctionPlayerId")
WHERE "status" = 'SOLD';

-- Round lifecycle timestamps.

ALTER TABLE "ReauctionRound"
ADD CONSTRAINT "ReauctionRound_timestamp_state"
CHECK (
  (
    "status" = 'DRAFT'
    AND "finalizedAt" IS NULL
    AND "startedAt" IS NULL
    AND "completedAt" IS NULL
  )
  OR
  (
    "status" = 'FINALIZED'
    AND "finalizedAt" IS NOT NULL
    AND "startedAt" IS NULL
    AND "completedAt" IS NULL
  )
  OR
  (
    "status" = 'ACTIVE'
    AND "finalizedAt" IS NOT NULL
    AND "startedAt" IS NOT NULL
    AND "startedAt" >= "finalizedAt"
    AND "completedAt" IS NULL
  )
  OR
  (
    "status" = 'COMPLETED'
    AND "finalizedAt" IS NOT NULL
    AND "startedAt" IS NOT NULL
    AND "completedAt" IS NOT NULL
    AND "startedAt" >= "finalizedAt"
    AND "completedAt" >= "startedAt"
  )
  OR
  (
    "status" = 'CANCELLED'
    AND "finalizedAt" IS NULL
    AND "startedAt" IS NULL
    AND "completedAt" IS NOT NULL
    AND "completedAt" >= "createdAt"
  )
);

-- Valid sale and ownership state.

ALTER TABLE "ReauctionAttempt"
ADD CONSTRAINT "ReauctionAttempt_sale_state"
CHECK (
  (
    "status" = 'SOLD'
    AND "teamId" IS NOT NULL
    AND "soldPrice" IS NOT NULL
    AND "soldPrice" >= "basePrice"
  )
  OR
  (
    "status" <> 'SOLD'
    AND "teamId" IS NULL
    AND "soldPrice" IS NULL
  )
);

-- Valid attempt lifecycle timestamps.

ALTER TABLE "ReauctionAttempt"
ADD CONSTRAINT "ReauctionAttempt_timestamp_state"
CHECK (
  (
    "status" IN ('QUEUED', 'NOT_AUCTIONED')
    AND "biddingStartedAt" IS NULL
    AND "biddingEndsAt" IS NULL
    AND "completedAt" IS NULL
  )
  OR
  (
    "status" = 'LIVE'
    AND "biddingStartedAt" IS NOT NULL
    AND "biddingEndsAt" IS NOT NULL
    AND "biddingEndsAt" > "biddingStartedAt"
    AND "completedAt" IS NULL
  )
  OR
  (
    "status" IN ('SOLD', 'UNSOLD')
    AND "biddingStartedAt" IS NOT NULL
    AND "biddingEndsAt" IS NOT NULL
    AND "completedAt" IS NOT NULL
    AND "biddingEndsAt" > "biddingStartedAt"
    AND "completedAt" >= "biddingEndsAt"
  )
);

ALTER TABLE "ReauctionRequest"
ADD CONSTRAINT "ReauctionRequest_withdrawal_time"
CHECK (
  "withdrawnAt" IS NULL
  OR "withdrawnAt" >= "createdAt"
);

-- Fail closed until authorized lifecycle writers exist.

CREATE FUNCTION public.reject_unintegrated_reauction_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION 'Reauction persistence is not enabled'
    USING ERRCODE = '23514';
END;
$function$;

CREATE TRIGGER "ReauctionRound_staged_write_fence"
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
ON public."ReauctionRound"
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_unintegrated_reauction_write();

CREATE TRIGGER "ReauctionAttempt_staged_write_fence"
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
ON public."ReauctionAttempt"
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_unintegrated_reauction_write();

CREATE TRIGGER "ReauctionRequest_staged_write_fence"
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
ON public."ReauctionRequest"
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_unintegrated_reauction_write();

-- Preserve existing bid behavior.
-- Reject attempt-specific bids until integration is verified.

ALTER TABLE "Bid"
ADD CONSTRAINT "Bid_reauction_staged_write_fence"
CHECK ("reauctionAttemptId" IS NULL);

COMMIT;
