# Pre-flight: gh3896_claims_deductible_amount_rpc_guard (Tier 3B, money path)

NOT APPLIED. Refs #3896 (the fifth column). Follow-up to PR #3939 (claims_guard_money_columns, merged ac9341ae, applied; proof comment 7359696566). R-097 notice applies before apply. R177-NEEDED. **The migration and the dashboard.html change in this PR go live as a pair: see the deploy order in the PR body.**

## What it does
1. `public.set_claim_deductible(p_claim_id uuid, p_amount numeric) RETURNS jsonb`, SECURITY DEFINER (owner postgres), `search_path = public, pg_temp`, EXECUTE to `authenticated` only (revoked from PUBLIC and anon). The claim owner can set `claims.deductible_amount` once: only while it is NULL and `claims.deductible_stripe_id` is NULL, `0 < amount <= 25000` (the named constant `c_max_deductible`; the owner's answer on #3959 comment 7391579333, "$25,000 (Recommended)"), at most 2 decimals. The claim row is locked FOR UPDATE.
2. `public.claims_guard_deductible_amount()` and trigger `claims_guard_deductible_amount` (`BEFORE INSERT OR UPDATE OF deductible_amount ON public.claims`), SECURITY INVOKER, the same recognition rule as `claims_guard_money_columns` (PR #3939) and `claims_guard_fee_stripe_columns` (PR #3892): refuses 42501 when `current_user IN ('anon','authenticated')` AND `auth.role() <> 'service_role'` AND NOT `is_admin_email()`. The RPC's own write passes because inside a SECURITY DEFINER function `current_user` is the owner (postgres): no flag, no setting, nothing to forge.

## Production facts read 2026-12-03 (read-only; project yeszghaspzwwstvsrioa)
- `claims.deductible_amount`: numeric(10,2), nullable, default NULL. `claims.deductible_stripe_id`: text, nullable.
- Existing values: `SELECT is_test, count(*), count(deductible_amount), min(deductible_amount), max(deductible_amount), count(*) FILTER (WHERE deductible_amount = 0), count(*) FILTER (WHERE deductible_amount > 25000), count(deductible_stripe_id) FROM public.claims GROUP BY is_test` returned: is_test=false: 7 claims, 0 with a deductible; is_test=true: 41 claims, 1 with a deductible, min = max = 1000.00, 0 zero, 0 above 25000. `deductible_stripe_id` is NULL on all 48. **No existing value is touched or invalidated by this migration** (it changes no data; the highest existing value, 1000.00, is under the cap).
- Triggers on `public.claims` today (pg_trigger, `not tgisinternal`): 23, including `claims_guard_money_columns` (enabled) and the other guards. No function in schema public has `deductible_amount` in its body (`prosrc ilike '%deductible_amount%'` matched nothing), so no existing trigger or function reads or writes it. The BEFORE UPDATE guards that could in principle refuse the RPC's write (`claims_guard_award_columns`, `claims_guard_referral_columns`, `claims_guard_out_of_state_alerted_at`, `claims_stamp_contractor_released_at`) all key on `current_user IN ('anon','authenticated')`, which is false inside the postgres-owned SECURITY DEFINER function; `claims_guard_measurement_shape` and `claims_enforce_payment_method_on_award` do not involve this column. `claims_guard_deductible_amount` and `set_claim_deductible` do not exist yet.

## Who writes `claims.deductible_amount` (main 9a12e4d3, repo grep)
- `supabase/functions/parse-loss-sheet/index.ts` (service-role client): unaffected, service_role is exempt.
- `dashboard.html` `saveDeferredDeductible()` and `saveClaimInfo()` (the claim-details edit form's "Deductible Amount" field): both moved to the RPC by this PR. **Before this change `saveClaimInfo()` also let an owner overwrite a parsed or earlier deductible from the edit form with no bound at all; that route is now closed (the input is read-only once a value is recorded).**
- No INSERT path sets it (trade-selector, project-info-*.html, auth-callback, react-app: none send the column). The react-app has no writer and no deductible UI; `dashboard.html` is the live homeowner page.
- No SQL function, view or trigger in the repo writes it.

## How "a deductible PaymentIntent exists" is recorded (read this before relying on the check)
Only `claims.deductible_stripe_id` could record it, and **nothing writes that column**: `create-payment-intent` (deductible_escrow, index.ts L472-L500) creates the Stripe PaymentIntent and does not persist its id on the claim or anywhere else (no table holds a deductible PaymentIntent; `quotes.payment_intent_id` is the platform fee, `hover_orders.homeowner_stripe_payment_intent_id` is the measurement). No page calls the deductible_escrow type today (only an unused helper in `react-app/app/lib/services.ts`). So the RPC's "no PaymentIntent recorded" test is correct and ready, but it can only ever see a value written by a person or by a future change. The charge-amount lever is closed regardless, by set-once + the cap + the direct-write guard. Recommended follow-up (not in this PR): have `create-payment-intent` write the PaymentIntent id to `claims.deductible_stripe_id` when it creates a deductible_escrow intent.

## Re-run before apply (SELECT only)
- `select proname from pg_proc where pronamespace='public'::regnamespace and (prosrc ilike '%deductible_amount%' or proname in ('set_claim_deductible','claims_guard_deductible_amount'))`: expect none except unrelated readers (views/functions that only SELECT it).
- `select tgname from pg_trigger where tgrelid='public.claims'::regclass and not tgisinternal`: no existing trigger on `deductible_amount`.
- `select count(*) filter (where deductible_amount > 25000) from public.claims`: expect 0 (the cap does not retro-reject; existing values are untouched either way).
- `select is_test, max(deductible_amount) from public.claims group by 1`.

## Order and apply
Independent of PR #3939, #3892 and every other claims guard: no shared object. Apply the forward file as postgres through the same route as the other claims guards. **Deploy order with the page: see the PR body (bold).**

## Rollback
`supabase/migrations_rollbacks/gh3896_claims_deductible_amount_rpc_guard_rollback.sql` drops the trigger, its function and the RPC. Roll the page back first (or in the same sitting), because the new page calls the RPC. Data is not touched.

## Proof
`supabase/tests/gh3896_deductible_rpc_proof.mjs` (PGlite, executed: 48 checks pass; BEFORE phase is the negative control; ROLLBACK phase matches BEFORE). Static: `supabase/functions/_shared/gh3896-deductible-rpc-static.test.ts` (Deno, runs in e2e-tests.yml) and `tests/gh3896-dashboard-deductible-rpc.mjs` (page; fails on main; workflow `static-gh3896-deductible-rpc-tests.yml`). A production proof after apply (one transaction, forced RAISE, an is_test claim, no COMMIT) is the apply session's to run: owner calls the RPC once, second call 55000, owner direct UPDATE 42501.
