-- STATUS (gh-1438, as of 2026-12-03T21:14:28Z): NOT APPLIED
-- FILE ROLE: forward file of set gh3896_claims_deductible_amount_rpc_guard (the STATUS is the set's; it describes the forward migration)
-- EVIDENCE: issue #3896 (fifth column, claims.deductible_amount); Ben's ruling on exec thread #3929, comment 7358560542: "option B, guard it and move the dashboard save behind an RPC that sets it only while NULL and no deductible PaymentIntent exists ... Build with the bound as a named constant so his number drops in."; the owner's answer on ask issue #3959, comment 7391579333: "$25,000 (Recommended)" to "What's the highest deductible the site should accept?"; the four-column sibling guard is PR #3939 (merged ac9341ae, applied, proof comment 7359696566 on #3896); proof in supabase/tests/gh3896_deductible_rpc_proof.mjs (PGlite, executed)
-- REPO COPY: none in supabase/migrations/ yet
-- DO NOT RUN FROM THIS DIRECTORY -- see supabase/migrations_drafts/README.md
--
-- gh-3896 (MONEY PATH): claims.deductible_amount can be set by a claim owner ONLY through public.set_claim_deductible(), once, within a
-- fixed cap. A browser session can no longer INSERT or UPDATE the column directly. And, for EVERY writer including service_role, the column
-- itself refuses a value that is not NULL or in (0, 25000] (CHECK claims_deductible_amount_range; REVIEW 7393120625 finding F1).
-- Tier: 3B (new SECURITY DEFINER function and new trigger on a money-path table). NOT APPLIED by the authoring session or by CI.
-- R-097 notice applies and its window must close BEFORE the apply (tier 3B, NOT protective-only: reviewer's tier comment 7393122370). R177-NEEDED.
-- It must go live together with the dashboard.html change AND the parse-loss-sheet and create-payment-intent changes in the same PR: see the DEPLOY ORDER in the PR body.
-- Rollback: supabase/migrations_rollbacks/gh3896_claims_deductible_amount_rpc_guard_rollback.sql
-- Pre-flight: supabase/migrations_rollbacks/gh3896_claims_deductible_amount_rpc_guard_pre-flight.md
-- Proof (PGlite): supabase/tests/gh3896_deductible_rpc_proof.mjs
--
-- Why. create-payment-intent (deductible_escrow) charges Math.round(Number(claims.deductible_amount) * 100) cents, read from the claim row.
-- The policy "Users can update own claims" has no column restriction and authenticated and anon hold UPDATE on every column, so a claim owner
-- could set any deductible_amount from the browser: a charge-amount lever. PR #3939 guarded the other four money columns and left this one
-- open because dashboard.html saveDeferredDeductible() (gh-3136) legitimately writes it as the homeowner's own session.
--
-- Writers of claims.deductible_amount on main (repo grep, 2026-12-03):
--   * supabase/functions/parse-loss-sheet/index.ts: service-role client, UPDATE of the parsed deductible. A homeowner drives it (the dashboard
--     invokes the function with the owner's login after an estimate upload), so it is the second path to the column: this PR makes the function
--     write NULL for an out-of-range parsed value, and the CHECK below refuses one from any writer.
--   * dashboard.html saveDeferredDeductible(): the authenticated owner, direct UPDATE. MOVED to the RPC by this PR.
--   * dashboard.html saveClaimInfo(): the "Deductible Amount" field of the claim-details edit form went out in a generic UPDATE built from
--     FormData. Also MOVED to the RPC by this PR (the field becomes read-only once a value is recorded).
--   * No INSERT path sets it (trade-selector, project-info-*.html, auth-callback and the react-app do not send the column).
--
-- Change.
--  (1) public.set_claim_deductible(p_claim_id uuid, p_amount numeric) RETURNS jsonb. SECURITY DEFINER, owner postgres, search_path pinned.
--      EXECUTE: authenticated only (revoked from PUBLIC and anon). Refusals, each with its own SQLSTATE and message:
--        28000  no signed-in user (auth.uid() is NULL)
--        22004  p_claim_id or p_amount is NULL
--        22023  p_amount <= 0
--        22023  p_amount has more than 2 decimal places
--        22003  p_amount is above the cap (c_max_deductible, 25000, defined once below)
--        42501  the claim does not exist or its user_id is not auth.uid() (one code and one message for both, so a caller cannot probe ids)
--        55000  the claim already has a deductible_amount (set-once: "only while NULL", Ben's ruling taken literally)
--        55006  a deductible PaymentIntent is already recorded on the claim (claims.deductible_stripe_id IS NOT NULL)
--      The claim row is locked FOR UPDATE, so two concurrent calls cannot both pass the NULL test.
--  (2) public.claims_guard_deductible_amount() + trigger claims_guard_deductible_amount, BEFORE INSERT OR UPDATE OF deductible_amount ON
--      public.claims, built exactly like claims_guard_money_columns (PR #3939) and claims_guard_fee_stripe_columns (PR #3892): SECURITY INVOKER,
--      refuses with 42501 when current_user is anon or authenticated AND the JWT role is not service_role AND the caller is not an admin
--      (is_admin_email()). An INSERT with a non-NULL value, or an UPDATE that changes the value in either direction (including clearing), is
--      refused; a value re-sent unchanged is not a change.
--
-- How the guard recognises the function's own write (no transaction-local setting, no flag). The function is SECURITY DEFINER and owned by
-- postgres, so inside it current_user is postgres, not authenticated; the guard's first test (current_user IN ('anon','authenticated')) is
-- false and the write passes. This is the same "owner-level (SECURITY DEFINER, postgres-owned) sessions are untouched" rule the two merged
-- guards use. The signal cannot be spoofed from the browser: current_user changes only through SET ROLE to a role the session is a member of,
-- authenticated and anon are members of no role, and there is no GUC or argument that makes the function or the trigger skip a check. The
-- proof (supabase/tests/gh3896_deductible_rpc_proof.mjs) attempts SET ROLE postgres as the owner and is refused.
--
-- The cap. c_max_deductible below is the named constant (dashboard.html carries a matching DEDUCTIBLE_MAX_USD and parse-loss-sheet a matching
-- MAX_DEDUCTIBLE_USD; create-payment-intent a matching MAX_DEDUCTIBLE_CENTS = 100 x the cap). SQL has no shared constant between a function body and a
-- table CHECK without adding a callable function that every client write would need EXECUTE on, so the number is written in this one file in exactly
-- three places (the constant, the pre-check and the CHECK, adjacent in the file) and gh3896-deductible-rpc-static.test.ts fails if any of the three, or
-- the page, parse-loss-sheet or create-payment-intent copy, differs. Raising the cap later: CREATE OR REPLACE the function and replace the constraint.
--
-- The CHECK (claims_deductible_amount_range): deductible_amount IS NULL OR (deductible_amount > 0 AND deductible_amount <= 25000). It binds service_role,
-- admins and owner-level sessions too, so no writer (parse-loss-sheet, a person with SQL) can leave an uncapped or non-positive value for
-- create-payment-intent to charge. Fail closed: a pre-check raises (P0A82) if any existing row would violate it, and ADD CONSTRAINT validates every row.
-- Production read 2026-12-03T21:53:38Z: 48 claims, 1 with a deductible, max 1000.00, 0 rows would violate.
--
-- ORDER. Separate function and trigger from claims_guard_money_columns (PR #3939), claims_guard_fee_stripe_columns (PR #3892),
-- claims_guard_platform_fee_charged, claims_guard_award_columns and the rest; no shared object, so it applies before or after any of them
-- and its rollback drops only its own three objects. (The trigger name sorts after claims_guard_bid_open and before claims_guard_fee_stripe_columns;
-- none of them reads or writes deductible_amount.)
--
-- Not changed: any existing function or trigger, any policy, any column grant, any data. Adds one CHECK constraint (ACCESS EXCLUSIVE lock for the
-- validation scan of a 48-row table, bounded by lock_timeout 5s).
-- Idempotent: CREATE OR REPLACE FUNCTION; DROP TRIGGER IF EXISTS before CREATE TRIGGER; DROP CONSTRAINT IF EXISTS before ADD CONSTRAINT; REVOKE/GRANT are repeatable.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF to_regprocedure('public.is_admin_email()') IS NULL OR to_regprocedure('auth.role()') IS NULL OR to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION 'gh3896: public.is_admin_email(), auth.role() and auth.uid() must exist' USING ERRCODE = 'P0A82';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'claims' AND column_name = 'deductible_amount'
                    AND data_type = 'numeric' AND numeric_scale = 2) THEN
    RAISE EXCEPTION 'gh3896: public.claims.deductible_amount is not numeric(_,2); re-read the column before applying' USING ERRCODE = 'P0A82';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.set_claim_deductible(p_claim_id uuid, p_amount numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  -- THE CAP, defined once. The owner's answer on ask issue #3959, comment 7391579333, to "What's the highest deductible the site should
  -- accept?": "$25,000 (Recommended)". Whole dollars. dashboard.html DEDUCTIBLE_MAX_USD must equal it.
  c_max_deductible CONSTANT numeric := 25000;
  v_uid     uuid := auth.uid();
  v_owner   uuid;
  v_current numeric;
  v_pi      text;
  v_rows    integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'set_claim_deductible: sign in first (gh-3896)' USING ERRCODE = '28000';
  END IF;
  IF p_claim_id IS NULL OR p_amount IS NULL THEN
    RAISE EXCEPTION 'set_claim_deductible: claim id and amount are required (gh-3896)' USING ERRCODE = '22004';
  END IF;
  IF p_amount <= 0 THEN
    RAISE EXCEPTION 'set_claim_deductible: the deductible must be greater than zero (gh-3896)' USING ERRCODE = '22023';
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'set_claim_deductible: the deductible may have at most 2 decimal places (gh-3896)' USING ERRCODE = '22023';
  END IF;
  IF p_amount > c_max_deductible THEN
    RAISE EXCEPTION 'set_claim_deductible: the deductible is above the maximum of % (gh-3896)', c_max_deductible USING ERRCODE = '22003';
  END IF;

  SELECT c.user_id, c.deductible_amount, c.deductible_stripe_id
    INTO v_owner, v_current, v_pi
    FROM public.claims c
   WHERE c.id = p_claim_id
     FOR UPDATE;
  IF NOT FOUND OR v_owner IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'set_claim_deductible: not your claim (gh-3896)' USING ERRCODE = '42501';
  END IF;
  IF v_current IS NOT NULL THEN
    RAISE EXCEPTION 'set_claim_deductible: a deductible is already recorded on this claim (gh-3896)' USING ERRCODE = '55000';
  END IF;
  IF v_pi IS NOT NULL AND v_pi <> '' THEN
    RAISE EXCEPTION 'set_claim_deductible: a deductible payment is already recorded on this claim (gh-3896)' USING ERRCODE = '55006';
  END IF;

  UPDATE public.claims SET deductible_amount = p_amount WHERE id = p_claim_id AND deductible_amount IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'set_claim_deductible: the write matched no row (gh-3896)' USING ERRCODE = '55000';
  END IF;
  RETURN jsonb_build_object('ok', true, 'claim_id', p_claim_id, 'deductible_amount', p_amount);
END;
$fn$;

COMMENT ON FUNCTION public.set_claim_deductible(uuid, numeric) IS
  'gh-3896: the only browser path that sets claims.deductible_amount. The claim owner (auth.uid() = claims.user_id), once (only while the column is NULL and claims.deductible_stripe_id is NULL), 0 < amount <= 25000 (owner answer #3959 comment 7391579333), at most 2 decimals. Returns {ok, claim_id, deductible_amount}. SQLSTATEs: 28000 not signed in, 22004 null argument, 22023 not positive or more than 2 decimals, 22003 above the cap, 42501 not the owner or no such claim, 55000 already set, 55006 a deductible payment is recorded. EXECUTE: authenticated only.';

REVOKE ALL ON FUNCTION public.set_claim_deductible(uuid, numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_claim_deductible(uuid, numeric) FROM anon;
GRANT EXECUTE ON FUNCTION public.set_claim_deductible(uuid, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.claims_guard_deductible_amount()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $guard$
BEGIN
  IF current_user IN ('anon', 'authenticated')
     AND COALESCE(auth.role(), '') <> 'service_role'
     AND NOT COALESCE(public.is_admin_email(), false) THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.deductible_amount IS NOT NULL THEN
        RAISE EXCEPTION 'claims: deductible_amount can only be set through set_claim_deductible(), by service_role or by an admin (gh-3896)'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.deductible_amount IS DISTINCT FROM OLD.deductible_amount THEN
      RAISE EXCEPTION 'claims: deductible_amount can only be changed through set_claim_deductible(), by service_role or by an admin (gh-3896)'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$guard$;

COMMENT ON FUNCTION public.claims_guard_deductible_amount() IS
  'gh-3896: BEFORE INSERT OR UPDATE OF deductible_amount guard on public.claims. Client roles (anon, authenticated) that are not admins cannot create a claim with a deductible_amount and cannot change it on UPDATE (42501); an unchanged value is not a change. service_role, admins and owner-level sessions (including the SECURITY DEFINER function set_claim_deductible(), whose current_user is its owner) are untouched. SECURITY INVOKER on purpose: current_user must be the caller.';

DROP TRIGGER IF EXISTS claims_guard_deductible_amount ON public.claims;
CREATE TRIGGER claims_guard_deductible_amount
  BEFORE INSERT OR UPDATE OF deductible_amount ON public.claims
  FOR EACH ROW EXECUTE FUNCTION public.claims_guard_deductible_amount();

-- The column CHECK. Same number as c_max_deductible above (25000, owner answer #3959 comment 7391579333).
DO $chk$
DECLARE
  v_bad integer;
BEGIN
  SELECT count(*) INTO v_bad FROM public.claims
   WHERE deductible_amount IS NOT NULL AND NOT (deductible_amount > 0 AND deductible_amount <= 25000);
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'gh3896: % claims row(s) hold a deductible_amount that is not in (0, 25000]; the CHECK would refuse them. Decide those rows first; nothing was changed', v_bad
      USING ERRCODE = 'P0A82';
  END IF;
END
$chk$;

ALTER TABLE public.claims DROP CONSTRAINT IF EXISTS claims_deductible_amount_range;
ALTER TABLE public.claims ADD CONSTRAINT claims_deductible_amount_range
  CHECK (deductible_amount IS NULL OR (deductible_amount > 0 AND deductible_amount <= 25000));
COMMENT ON CONSTRAINT claims_deductible_amount_range ON public.claims IS
  'gh-3896: deductible_amount is NULL or greater than 0 and at most 25000 (owner answer, #3959 comment 7391579333: "$25,000 (Recommended)"), for every writer. Keep equal to c_max_deductible in set_claim_deductible().';

COMMIT;
