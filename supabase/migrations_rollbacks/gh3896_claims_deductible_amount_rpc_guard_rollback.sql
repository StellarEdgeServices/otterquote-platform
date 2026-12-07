-- STATUS (gh-1438, as of 2026-12-03T21:14:28Z): NOT APPLIED
-- FILE ROLE: rollback file of set gh3896_claims_deductible_amount_rpc_guard (the STATUS is the set's; it describes the forward migration)
-- EVIDENCE: written by gh-3896; the forward file creates exactly the three objects dropped here and changes nothing else
-- REPO COPY: none in supabase/migrations/ (this is a manual reference rollback)
-- DO NOT RUN FROM THIS DIRECTORY -- see supabase/migrations_drafts/README.md
--
-- gh-3896 ROLLBACK for supabase/migrations_drafts/gh3896_claims_deductible_amount_rpc_guard.sql
--
-- Manual reference only. Never rename this into a 14-digit timestamp or move it into
-- supabase/migrations/ -- the CLI would replay it FORWARD and undo the guard it exists to revert.
-- Drops the CHECK constraint, the trigger, its function and the RPC only. It touches none of the claims_guard_money_columns (PR #3939), gh2710, gh2491, gh2519,
-- gh2564 or gh2626 objects, so it is safe in any order relative to their rollbacks. Rolling back re-opens the browser write of
-- claims.deductible_amount (the pre-change state), and the dashboard.html that calls set_claim_deductible() would then fail on a missing
-- function: roll the page back (revert the PR's dashboard.html change) FIRST, or in the same sitting. (The two Edge Function changes in the PR,
-- parse-loss-sheet writing NULL for an out-of-range deductible and create-payment-intent refusing an out-of-range deductible charge, are harmless without
-- the constraint and can stay.) Rolling back the CHECK re-opens the service_role write of an uncapped value. No data is touched: a deductible
-- recorded through the RPC stays. If the forward file was applied through the ledger, also delete its supabase_migrations.schema_migrations row.

BEGIN;

ALTER TABLE public.claims DROP CONSTRAINT IF EXISTS claims_deductible_amount_range;
DROP TRIGGER IF EXISTS claims_guard_deductible_amount ON public.claims;
DROP FUNCTION IF EXISTS public.claims_guard_deductible_amount();
DROP FUNCTION IF EXISTS public.set_claim_deductible(uuid, numeric);

COMMIT;
