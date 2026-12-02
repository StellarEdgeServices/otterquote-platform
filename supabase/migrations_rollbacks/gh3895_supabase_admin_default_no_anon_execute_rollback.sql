-- STATUS (as of 2026-12-02T18:29:46Z): NOT APPLIED. Rollback for supabase/migrations_drafts/gh3895_supabase_admin_default_no_anon_execute.sql (never applied; nothing to roll back until the forward is applied).
-- Restores supabase_admin's function defaults: (supabase_admin, public, f) back to include anon=X, and PUBLIC=X back to the built-in default.
-- Functions created while the forward was in force keep their ACLs. Safe to run twice. Tier 3B (R-097 notice). Same permission caveat as the forward: the platform may refuse.
BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin GRANT EXECUTE ON FUNCTIONS TO PUBLIC;

COMMIT;
