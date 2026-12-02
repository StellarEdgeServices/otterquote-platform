-- STATUS (as of 2026-12-02T20:49:37Z): NOT APPLIED. Rollback for supabase/migrations_drafts/gh3895_revoke_anon_execute_contractor_directory_rpcs.sql (never applied; nothing to roll back until the forward is applied).
-- Restores the production ACL read on 2026-12-02 for both functions, entry order included:
--   {postgres=X/postgres,service_role=X/postgres,anon=X/postgres,authenticated=X/postgres}
-- (no PUBLIC entry existed, so none is added). Safe to run twice. Tier 3B (R-097 notice).
BEGIN;

SET LOCAL lock_timeout = '5s';

REVOKE EXECUTE ON FUNCTION public.get_contractors_public() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.get_contractor_licenses_public(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.get_contractors_public() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_contractors_public() TO anon;
GRANT EXECUTE ON FUNCTION public.get_contractors_public() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_contractor_licenses_public(uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_contractor_licenses_public(uuid[]) TO anon;
GRANT EXECUTE ON FUNCTION public.get_contractor_licenses_public(uuid[]) TO authenticated;

COMMIT;
