BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TYPE "AuthOperationStatus"
ADD VALUE 'HANDED_OFF';

COMMIT;
