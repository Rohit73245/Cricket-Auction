BEGIN;

-- Acquire the terminal protection parent lock before
-- the reference protection trigger locks child rows.
--
-- PostgreSQL executes triggers of the same kind in
-- alphabetical name order.
--
-- Preserve both existing trigger functions, their
-- conditions, reference checks and activation fences.

ALTER TRIGGER "Bid_protect_terminal_results"
ON public."Bid"
RENAME TO "Bid_00_protect_terminal_results";

COMMIT;
