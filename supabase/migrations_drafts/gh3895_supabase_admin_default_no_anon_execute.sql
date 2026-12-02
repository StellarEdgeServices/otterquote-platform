-- STATUS (gh-1438, as of 2026-12-02T18:29:46Z): NOT APPLIED
-- FILE ROLE: forward file of set gh3895_supabase_admin_default_no_anon_execute (rollback: supabase/migrations_rollbacks/gh3895_supabase_admin_default_no_anon_execute_rollback.sql)
-- EVIDENCE: #3895 body and TRIAGE: ADMIT comment (production yeszghaspzwwstvsrioa, read-only SELECTs, CTO run 108 on 2026-11-23, re-run 2026-12-02): pg_default_acl row (supabase_admin, public, f) = {postgres=X/supabase_admin,anon=X/supabase_admin,authenticated=X/supabase_admin,service_role=X/supabase_admin}; it is the only public function-default row matching anon=X; supabase_admin owns 0 functions and 0 relations in public today, so this is a latent exposure, not a live leak. No database was written to produce this file.
-- REPO COPY: none (draft). When applied, file it under its ledger version in supabase/migrations/ and move the rollback beside the other filed rollbacks.
-- DO NOT RUN FROM THIS DIRECTORY -- see supabase/migrations_drafts/README.md
--
-- Migration: gh3895_supabase_admin_default_no_anon_execute
-- GitHub: #3895 (Refs, never closes). Project P09. Tier 3B (changes default privileges on every FUTURE supabase_admin-created function). R-097 notice, Dustin's word before any apply.
-- Audit that accompanies it: docs/security/gh3895-anon-definer-audit.md (the ten anon-executable SECURITY DEFINER functions; none is UNSAFE for anon, so this file revokes no existing function).
--
-- NOT APPLIED, AND MAY NOT BE APPLICABLE. The platform may refuse to alter supabase_admin's default privileges: whether it does is UNCONFIRMED.
--   The sibling draft supabase/migrations_drafts/gh3256b_default_privs_no_anon_execute.sql records (WHY NOT supabase_admin) that ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin
--   needs membership in supabase_admin or superuser, that the migration role postgres has neither in production, and that a throwaway-Postgres proof shows 42501. That is a
--   proof on a scratch cluster, not a production attempt. If production also raises 42501, the whole transaction rolls back and nothing changes (safe to attempt, one statement
--   per default row, wrapped in one BEGIN/COMMIT with assertions).
--
-- PLAN B if the platform refuses (the CI-gate fallback, same approach as #3262 / gh-3256): scripts/new-table-truncate-revoke-check.py, run by
--   .github/workflows/new-table-truncate-revoke.yml (diff-scoped, self-tested, fails a PR whose migration CREATEs a public table without the matching REVOKE). #3256's gate
--   covers tables only. The function analog does not exist yet: a sibling gate that fails a PR whose supabase/migrations/**/*.sql adds a CREATE FUNCTION in public without an
--   explicit REVOKE EXECUTE ... FROM PUBLIC, anon (or an explicit GRANT to a named role set). permissions-ratchet.py (gh-1767) only catches added GRANTs, not a missing REVOKE.
--   Also note: every public function this repo creates is created through migrations as postgres, whose own defaults gh3256b already fixed (applied, ledger 20261115185916),
--   so the supabase_admin row bites only for an object created as supabase_admin (for example a dashboard-created or extension-created function).
--
-- WHAT.
--   1. IN SCHEMA public ... FROM anon: removes the explicit anon entry from supabase_admin's public function defaults. This is the row the issue's closes-on counts.
--   2. FROM PUBLIC (global, no IN SCHEMA): PUBLIC's EXECUTE is Postgres's built-in function default, not an entry in the public-schema row, and a schema-scoped REVOKE cannot
--      subtract it (gh3256b's proof). Anon inherits PUBLIC, so without statement 2 a new supabase_admin function stays anon-callable through PUBLIC even after statement 1.
--      JUDGMENT CALL FOR DUSTIN: the global form applies to functions supabase_admin creates in ANY schema from now on, including extension installs run as supabase_admin;
--      a later extension that expects PUBLIC EXECUTE on its functions would then need an explicit GRANT. Delete statement 2 and its assertion block if that is not wanted;
--      the closes-on query passes with statement 1 alone. The rollback undoes both.
--   authenticated and service_role keep their explicit entries in the public row, so a new RPC the signed-in app calls still works with no extra GRANT.
--   EXISTING functions are not touched. Tables (arwdDxtm) and sequences (rwU) defaults are NOT touched: recommended follow-up, see the audit's "Still owed".
--
-- Rerun-safe: revoking an absent default privilege is a no-op; the assertions pass on a second run.
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $post$
DECLARE
  v_anon int; v_keep int; v_rows int;
BEGIN
  -- the issue's closes-on: no public function default row left that grants anon
  SELECT count(*) INTO v_rows
    FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
   WHERE n.nspname = 'public' AND d.defaclobjtype = 'f' AND d.defaclacl::text LIKE '%anon=X%';
  IF v_rows <> 0 THEN
    RAISE EXCEPTION 'gh3895: % public function default row(s) still grant anon EXECUTE', v_rows USING ERRCODE = 'P0B57';
  END IF;
  SELECT count(*) FILTER (WHERE e.grantee = 'anon'::regrole),
         count(*) FILTER (WHERE e.grantee IN ('authenticated'::regrole, 'service_role'::regrole) AND e.privilege_type = 'EXECUTE')
    INTO v_anon, v_keep
    FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) e
   WHERE d.defaclrole = 'supabase_admin'::regrole AND d.defaclnamespace = 'public'::regnamespace AND d.defaclobjtype = 'f';
  IF v_anon <> 0 THEN
    RAISE EXCEPTION 'gh3895: anon still has EXECUTE in supabase_admin''s public function defaults (% entries)', v_anon USING ERRCODE = 'P0B57';
  END IF;
  IF v_keep <> 2 THEN
    RAISE EXCEPTION 'gh3895: authenticated/service_role lost EXECUTE in supabase_admin''s public function defaults (% entries, want 2)', v_keep USING ERRCODE = 'P0B57';
  END IF;
END
$post$;

COMMIT;
