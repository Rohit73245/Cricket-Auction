-- Distinguish never-presented players from genuinely unsold players.
-- Existing rows and existing enum values remain unchanged.
-- This migration must be verified on isolated PostgreSQL first.

ALTER TYPE public."PlayerAuctionStatus"
ADD VALUE 'NOT_AUCTIONED';
