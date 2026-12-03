# Pre-flight: gh3896_claims_money_columns_guard (Tier 3B, money path)

NOT APPLIED. Refs #3896. Follow-up to #2710 / PR #3892, same construction, four more columns. Protective only (R-134). R-097 notice applies before apply. R177-NEEDED.

## What it does
Adds `public.claims_guard_money_columns()` (SECURITY INVOKER, `search_path = public, pg_temp`) and the trigger `claims_guard_money_columns` (`BEFORE INSERT OR UPDATE OF deductible_stripe_id, signed_contract_price, live_charge_authorized_at, live_charge_authorized_by ON public.claims`). For client callers (`anon`/`authenticated`, JWT role not `service_role`, not an admin email) it refuses with SQLSTATE 42501 an INSERT that sets any of the four and an UPDATE that changes any. An unchanged value is not a change. `service_role`, admins and owner-level sessions are untouched.

## HELD: claims.deductible_amount (not in this set)
Issue #3896 lists five columns. `deductible_amount` has a legitimate client writer: `dashboard.html` `saveDeferredDeductible()` (gh-3136), an authenticated owner `UPDATE claims SET deductible_amount`. Guarding it would break that save, so it is left unguarded pending Ben's ruling (exec thread #3929; recommendation there: owner-only bounded RPC for the dashboard save). `create-payment-intent` still reads `deductible_amount * 100` as the charge amount until that lands. This PR must not be used to close #3896.

## Who writes the columns today (repo grep, run on origin/main c5933389)
- `signed_contract_price`: `docusign-webhook` (price-verify payload, service-role client) and `admin-reissue-contract/reissue-plan.ts` (reset to null, service-role). No client write.
- `live_charge_authorized_at`: set out of band by a human (owner-level SQL) and the one-time v117 backfill (`20260902031413_v117_claims_live_charge_authorization.sql`); Edge Functions only read it. `live_charge_authorized_by`: no writer in the repo.
- `deductible_stripe_id`: no writer in the repo (the issue notes the enumeration may be incomplete).
- Re-run before apply (SELECT only): `select proname from pg_proc where pronamespace='public'::regnamespace and (prosrc ilike '%deductible_stripe_id%' or prosrc ilike '%signed_contract_price%' or prosrc ilike '%live_charge_authorized%')` and `select tgname from pg_trigger where tgrelid='public.claims'::regclass and not tgisinternal`. Do not apply if a SQL function or a non-service-role path writes any of the four, and confirm the human live-charge authorisation is run as postgres or service_role, not a user JWT.

## Order
Independent of gh2710 (PR #3892), gh2491, gh2626, gh2519, gh2564: no shared object. Requires `public.is_admin_email()` and `auth.role()` (both live).

## Rollback
`supabase/migrations_rollbacks/gh3896_claims_money_columns_guard_rollback.sql` drops the trigger and function only.

## Proof
`supabase/tests/gh3896_claims_money_columns_guard_proof.sql` via `gh3896_claims_money_columns_guard_proof_run.sh`. UNEXECUTED: the authoring host has no psql, so only the static test `supabase/functions/_shared/gh3896-claims-money-guard-static.test.ts` has run. Run the proof on a throwaway Postgres before APPLY-REVIEW.
