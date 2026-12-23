BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE "AuthPreparationRequest"
DROP CONSTRAINT "AuthPreparationRequest_kind_valid";

ALTER TABLE "AuthPreparationRequest"
ADD CONSTRAINT "AuthPreparationRequest_kind_valid"
CHECK ("kind" IN (
    'EMAIL_LOGIN',
    'GOOGLE_CHALLENGE',
    'GOOGLE_LOGIN',
    'SESSION_REFRESH',
    'SESSION_RESTORE',
    'SESSION_LOGOUT'
));

COMMIT;
