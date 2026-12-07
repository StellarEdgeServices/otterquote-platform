-- STATUS (gh-1438, as of 2026-12-02T20:49:37Z): NOT APPLIED
-- FILE ROLE: forward file of set gh3895_revoke_anon_execute_contractor_directory_rpcs (rollback: supabase/migrations_rollbacks/gh3895_revoke_anon_execute_contractor_directory_rpcs_rollback.sql)
-- EVIDENCE: production yeszghaspzwwstvsrioa, read-only SELECTs 2026-12-02 (CTO run 109, worker fix3938). pg_proc.proacl of both functions today =
--   {postgres=X/postgres,service_role=X/postgres,anon=X/postgres,authenticated=X/postgres}; both SECURITY DEFINER, search_path=public, owner postgres, one overload each, no PUBLIC entry.
--   Every caller on main sits behind Auth.requireAuth() (static pages) or the signed-in (homeowner) route group (react-app): bids.html:627,673; contractor-about.html:519,549;
--   repair-intake.html:1376; react-app (homeowner)/bids/use-bids-data.ts:105,212; (homeowner)/repair-intake/use-repair-intake-data.ts:81. No Edge Function, Netlify edge function,
--   RLS policy, view or other function references either one (pg_policy, pg_proc in public/auth/storage/realtime, pg_views scanned). So only authenticated (signed-in browsers) and
--   service_role need EXECUTE. See docs/security/gh3895-anon-definer-audit.md for the other eight functions, which have logged-out callers and are NOT touched here.
-- REPO COPY: none (draft). When applied, file it under its ledger version in supabase/migrations/ and move the rollback beside the other filed rollbacks.
-- DO NOT RUN FROM THIS DIRECTORY -- see supabase/migrations_drafts/README.md
--
-- Migration: gh3895_revoke_anon_execute_contractor_directory_rpcs
-- GitHub: #3895 (Refs, never closes). Project P09. Tier 3B (a grant change). R-097 notice; this one removes capability from logged-out visitors only.
--
-- WHAT. For the two public.* SECURITY DEFINER functions that have no logged-out caller:
--   public.get_contractors_public()
--   public.get_contractor_licenses_public(uuid[])
-- REVOKE EXECUTE FROM PUBLIC, anon; then GRANT EXECUTE TO authenticated, service_role (explicit; a no-op today because both entries already exist).
-- Signed-in users (bids, repair intake, contractor profile pages) and the service role keep running them; a logged-out caller gets 42501 permission denied.
-- The other eight anon-executable SECURITY DEFINER functions are NOT changed: each has a live logged-out caller (lead funnel, partner signup, referral pages, vanity redirect,
-- RLS policies evaluated as anon).
--
-- WHAT THIS DOES NOT DO. It does not change pg_default_acl. The earlier draft of this PR carried ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin ...; it was removed because
--   (1) the migration role postgres is not a superuser and not a member of supabase_admin (production, 2026-12-02), so the statement is refused with 42501 and, inside this
--       transaction, would roll back the REVOKEs above;
--   (2) alone it is cosmetic: a new supabase_admin function stays anon-callable through PUBLIC (local proof in APPLY-REVIEW 7357736598);
--   (3) its FROM PUBLIC companion would strip authenticated and service_role from future platform functions (same review).
--   The #3895 closes-on query (pg_default_acl ... like '%anon=X%') therefore still returns 1 after this file; see the PR body for what remains.
--
-- Rerun-safe: REVOKE of an absent entry and GRANT of a present entry are no-ops; the assertions pass on a second run. One transaction: any assertion failure rolls everything back.
BEGIN;

SET LOCAL lock_timeout = '5s';

REVOKE EXECUTE ON FUNCTION public.get_contractors_public() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_contractor_licenses_public(uuid[]) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_contractors_public() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_contractor_licenses_public(uuid[]) TO authenticated, service_role;

DO $post$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.get_contractors_public()', 'public.get_contractor_licenses_public(uuid[])'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'gh3895: anon can still execute %', f USING ERRCODE = 'P0B57';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) e WHERE p.oid = f::regprocedure AND e.grantee = 0) THEN
      RAISE EXCEPTION 'gh3895: PUBLIC still has EXECUTE on %', f USING ERRCODE = 'P0B57';
    END IF;
    IF NOT (has_function_privilege('authenticated', f, 'EXECUTE') AND has_function_privilege('service_role', f, 'EXECUTE')) THEN
      RAISE EXCEPTION 'gh3895: authenticated/service_role lost EXECUTE on %', f USING ERRCODE = 'P0B57';
    END IF;
  END LOOP;
END
$post$;

COMMIT;
