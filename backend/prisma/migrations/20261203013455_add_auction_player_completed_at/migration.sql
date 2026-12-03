BEGIN;

-- Add dedicated player completion timestamp.
ALTER TABLE "AuctionPlayer"
ADD COLUMN "completedAt" TIMESTAMP(3);

-- Approximate historical completion timestamps.
UPDATE "AuctionPlayer"
SET "completedAt" = "updatedAt"
WHERE status IN ('SOLD', 'UNSOLD');

-- Verify historical backfill.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "AuctionPlayer"
        WHERE status IN ('SOLD', 'UNSOLD')
        AND "completedAt" IS NULL
    ) THEN
        RAISE EXCEPTION 'Completion timestamp backfill failed.';
    END IF;
END $$;

COMMIT;
